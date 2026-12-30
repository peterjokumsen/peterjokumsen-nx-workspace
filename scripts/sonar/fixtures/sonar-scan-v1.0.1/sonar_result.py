#!/usr/bin/env python3
"""Validate and summarize a versioned local Sonar preflight result."""
import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

CONTRACT = "sonar-local-result"
SCHEMA_VERSION = 1
STATUS_EXIT = {
    "passed": 0,
    "invalid": 1,
    "blocked": 2,
    "unavailable": 3,
    "gate-failed": 4,
    "findings": 5,
}
STATUS_RANK = {
    "invalid": 1,
    "blocked": 2,
    "unavailable": 3,
    "gate-failed": 4,
    "findings": 5,
    "passed": 100,
}
MODES = {"preflight", "submit"}
COVERAGE_STATES = {"full", "partial", "unavailable"}
REPORT_STATES = {"available", "missing", "invalid", "stale"}
LANGUAGE_FORMATS = {
    "go": {"go-coverprofile"},
    "javascript": {"lcov"},
    "typescript": {"lcov"},
    "python": {"cobertura"},
}
LANGUAGES = set(LANGUAGE_FORMATS)
FORMATS = {"go-coverprofile", "lcov", "cobertura"}
GATE_STATES = {"not-evaluated", "passed", "failed", "warning", "unknown"}
FINDINGS_STATES = {"not-evaluated", "available", "unavailable"}
FINDING_TYPES = {"BUG", "VULNERABILITY", "CODE_SMELL", "SECURITY_HOTSPOT"}
SEVERITIES = {"INFO", "MINOR", "MAJOR", "CRITICAL", "BLOCKER"}
DIAGNOSTIC_SEVERITIES = {"info", "warning", "error"}
CAPABILITY_PLANS = {
    "not-evaluated", "unknown", "FREE", "OSS", "PAID", "TEAM", "ENTERPRISE",
}
CAPABILITY_VISIBILITIES = {
    "not-evaluated", "unknown", "public", "private",
}
CAPABILITY_ANALYSIS_MODES = {
    "not-evaluated", "unknown", "ci-based", "automatic",
}
CAPABILITY_BRANCH_ANALYSIS = {
    "not-evaluated", "unknown", "eligible", "ineligible",
}
ELIGIBLE_PLANS = {"OSS", "PAID", "TEAM", "ENTERPRISE"}
SHA40 = re.compile(r"^[0-9a-f]{40}$")
SHA256 = re.compile(r"^[a-f0-9]{64}$")
TARGET_SUFFIX = re.compile(r"^([a-f0-9]{12})-([a-z0-9]{12,32})$")
TOKEN_ASSIGNMENT = re.compile(
    r"(?i)\b(token|password|login|secret|apikey|api_key)\s*[=:]\s*[^\s&\"']+"
)
AUTHORIZATION = re.compile(
    r"(?i)(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+"
)
SENSITIVE_QUERY = {"token", "password", "secret", "login", "authorization",
                   "apikey", "api_key"}

TOP_LEVEL = (
    "schemaVersion", "contract", "mode", "status", "exitCode", "advisory",
    "generatedAt", "candidate", "project", "submission", "scope",
    "capability", "task", "gate", "findingsStatus", "findingsTotal",
    "findings", "diagnostics", "limitations",
)
CANDIDATE_KEYS = ("commitSha", "branch", "clean", "baseline")
BASELINE_KEYS = ("branch", "commitSha")
PROJECT_KEYS = ("key", "organization", "hostUrl", "targetBranch",
                "namespacePrefix")
SUBMISSION_KEYS = ("requested", "uploadAttempted", "authConfigured")
SCOPE_KEYS = ("coverage", "reports")
REPORT_KEYS = ("language", "format", "path", "status", "bytes", "sha256")
CAPABILITY_KEYS = (
    "plan", "projectVisibility", "analysisMode", "branchAnalysis",
)
TASK_KEYS = ("id", "status", "analysisId")
GATE_KEYS = ("status", "rawStatus", "conditions")
CONDITION_KEYS = ("metricKey", "status", "actualValue", "errorThreshold",
                  "comparator")
FINDING_KEYS = ("key", "rule", "type", "severity", "file", "line", "message",
                "link")
IMPACT_KEYS = ("softwareQuality", "severity")
DIAGNOSTIC_KEYS = ("code", "severity", "message")

CLASS_RANK = {
    "invalid": 1,
    "unsafe-target": 2,
    "blocked": 2,
    "stale-candidate": 3,
    "provenance-mismatch": 3,
    "incomplete-coverage": 3,
    "unavailable": 3,
    "gate-failed": 4,
    "findings": 5,
    "preflight-ready": 100,
    "analysis-passed": 100,
}
CLASS_ORDER = {
    "invalid": 0,
    "unsafe-target": 0,
    "blocked": 1,
    "stale-candidate": 0,
    "provenance-mismatch": 1,
    "incomplete-coverage": 2,
    "unavailable": 3,
    "gate-failed": 0,
    "findings": 0,
    "preflight-ready": 0,
    "analysis-passed": 0,
}
CLASS_EXIT = {
    "invalid": 1,
    "unsafe-target": 2,
    "blocked": 2,
    "stale-candidate": 3,
    "provenance-mismatch": 3,
    "incomplete-coverage": 3,
    "unavailable": 3,
    "gate-failed": 4,
    "findings": 5,
    "preflight-ready": 0,
    "analysis-passed": 0,
}


class ContractError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


def _redact(value):
    if not isinstance(value, str):
        return ""
    value = TOKEN_ASSIGNMENT.sub(r"\1=[redacted]", value)
    return AUTHORIZATION.sub(r"\1[redacted]", value)


def _schema_error(message):
    raise ContractError("schema-invalid", message)


def _exact_keys(value, required, where, optional=()):
    if not isinstance(value, dict):
        _schema_error(f"{where} must be an object")
    required = set(required)
    allowed = required | set(optional)
    missing = sorted(required - set(value))
    extra = sorted(set(value) - allowed)
    if missing:
        _schema_error(f"{where} is missing required field(s): {', '.join(missing)}")
    if extra:
        _schema_error(f"{where} has unexpected field(s): {', '.join(extra)}")
    return value


def _string(value, where):
    if not isinstance(value, str):
        _schema_error(f"{where} must be a string")
    return value


def _nonempty_string(value, where):
    text = _string(value, where)
    if not text.strip():
        _schema_error(f"{where} must not be empty")
    return text


def _boolean(value, where):
    if not isinstance(value, bool):
        _schema_error(f"{where} must be a boolean")
    return value


def _integer(value, where, minimum=None):
    if isinstance(value, bool) or not isinstance(value, int):
        _schema_error(f"{where} must be an integer")
    if minimum is not None and value < minimum:
        _schema_error(f"{where} must be >= {minimum}")
    return value


def _array(value, where):
    if not isinstance(value, list):
        _schema_error(f"{where} must be an array")
    return value


def _enum(value, allowed, where):
    if not isinstance(value, str) or value not in allowed:
        _schema_error(f"{where} has unsupported value {value!r}")
    return value


def _validate_identity(value):
    if not isinstance(value, dict):
        _schema_error("result must be a JSON object")
    if "schemaVersion" not in value or "contract" not in value:
        _schema_error("result must declare schemaVersion and contract")
    version = value.get("schemaVersion")
    if isinstance(version, bool) or version != SCHEMA_VERSION:
        raise ContractError(
            "unsupported-contract",
            f"Unsupported schemaVersion {version!r}; expected {SCHEMA_VERSION}",
        )
    if value.get("contract") != CONTRACT:
        raise ContractError(
            "unsupported-contract",
            f"Unsupported contract {value.get('contract')!r}; "
            f"expected {CONTRACT!r}",
        )


def _validate_generated_at(value):
    generated_at = _string(value, "generatedAt")
    try:
        parsed = datetime.fromisoformat(generated_at.replace("Z", "+00:00"))
    except ValueError:
        _schema_error("generatedAt must be an RFC 3339 date-time")
    if parsed.tzinfo is None:
        _schema_error("generatedAt must be an RFC 3339 date-time")


def _validate_string_fields(item, keys, where):
    for key in keys:
        _string(item[key], f"{where}.{key}")


def _validate_bool_fields(item, keys, where):
    for key in keys:
        _boolean(item[key], f"{where}.{key}")


def _validate_candidate(value):
    candidate = _exact_keys(value, CANDIDATE_KEYS, "candidate")
    _string(candidate["commitSha"], "candidate.commitSha")
    _string(candidate["branch"], "candidate.branch")
    _boolean(candidate["clean"], "candidate.clean")
    baseline = _exact_keys(candidate["baseline"], BASELINE_KEYS,
                           "candidate.baseline")
    _validate_string_fields(baseline, BASELINE_KEYS, "candidate.baseline")


def _validate_project(value):
    project = _exact_keys(value, PROJECT_KEYS, "project")
    _validate_string_fields(project, PROJECT_KEYS, "project")


def _validate_submission(value):
    submission = _exact_keys(value, SUBMISSION_KEYS, "submission")
    _validate_bool_fields(submission, SUBMISSION_KEYS, "submission")


def _validate_report(value, where):
    report = _exact_keys(value, REPORT_KEYS, where)
    language = _enum(report["language"], LANGUAGES, f"{where}.language")
    fmt = _enum(report["format"], FORMATS, f"{where}.format")
    if fmt not in LANGUAGE_FORMATS[language]:
        _schema_error(
            f"{where}.format {fmt!r} is not supported for language "
            f"{language!r}"
        )
    path = _string(report["path"], f"{where}.path")
    if not _safe_relative_path(path):
        _schema_error(f"{where}.path must be a clean repository-relative path")
    status = _enum(report["status"], REPORT_STATES, f"{where}.status")
    size = _integer(report["bytes"], f"{where}.bytes", minimum=0)
    sha = _string(report["sha256"], f"{where}.sha256")
    if not (sha == "" or SHA256.fullmatch(sha)):
        _schema_error(f"{where}.sha256 must be empty or a lowercase SHA-256")
    if status == "available":
        if size <= 0 or not SHA256.fullmatch(sha):
            _schema_error(
                f"{where} with status available requires positive bytes and "
                "a lowercase SHA-256"
            )
    elif size != 0 or sha != "":
        _schema_error(
            f"{where} with status {status} must not include bytes or sha256"
        )


def _computed_coverage(reports):
    if not reports:
        return "unavailable"
    available = sum(1 for report in reports
                    if report["status"] == "available")
    if available == len(reports):
        return "full"
    if available > 0:
        return "partial"
    return "unavailable"


def _validate_scope(value):
    scope = _exact_keys(value, SCOPE_KEYS, "scope")
    coverage = _enum(scope["coverage"], COVERAGE_STATES, "scope.coverage")
    reports = _array(scope["reports"], "scope.reports")
    paths = set()
    for index, report in enumerate(reports):
        _validate_report(report, f"scope.reports[{index}]")
        path = report["path"]
        if path in paths:
            raise ContractError(
                "duplicate-coverage-report",
                f"duplicate coverage report path {path!r}",
            )
        paths.add(path)
    computed = _computed_coverage(reports)
    if coverage != computed:
        _schema_error(
            f"scope.coverage is {coverage!r} but reports compute {computed!r}"
        )


def _validate_capability(value):
    capability = _exact_keys(value, CAPABILITY_KEYS, "capability")
    plan = _enum(capability["plan"], CAPABILITY_PLANS, "capability.plan")
    visibility = _enum(
        capability["projectVisibility"], CAPABILITY_VISIBILITIES,
        "capability.projectVisibility",
    )
    analysis_mode = _enum(
        capability["analysisMode"], CAPABILITY_ANALYSIS_MODES,
        "capability.analysisMode",
    )
    branch = _enum(
        capability["branchAnalysis"], CAPABILITY_BRANCH_ANALYSIS,
        "capability.branchAnalysis",
    )
    if plan == "FREE" and branch == "eligible":
        _schema_error("capability FREE plan cannot be branch-analysis eligible")
    if plan == "OSS" and visibility != "public" and branch == "eligible":
        _schema_error(
            "capability OSS branch analysis requires a verified public project"
        )
    if analysis_mode != "ci-based" and branch == "eligible":
        _schema_error(
            "capability branch-analysis eligibility requires ci-based "
            "analysis mode"
        )
    if branch == "eligible" and plan not in ELIGIBLE_PLANS:
        _schema_error(
            f"capability plan {plan!r} cannot be branch-analysis eligible"
        )


def _validate_task(value, candidate):
    if value is None:
        return
    task = _exact_keys(value, TASK_KEYS, "task", optional=("revision",))
    _validate_string_fields(task, TASK_KEYS, "task")
    _nonempty_string(task["id"], "task.id")
    _nonempty_string(task["status"], "task.status")
    if "revision" not in task:
        return
    revision = _string(task["revision"], "task.revision")
    if not SHA40.fullmatch(revision):
        _schema_error(
            "task.revision must be a lowercase 40-character commit SHA"
        )
    commit = candidate["commitSha"]
    if not SHA40.fullmatch(commit) or revision != commit:
        _schema_error(
            "task.revision must match candidate.commitSha exactly"
        )


def _validate_task_evidence(task, gate, findings_status, candidate):
    if task is None:
        if gate["status"] != "not-evaluated" or findings_status == "available":
            _schema_error("gate/findings evidence requires task evidence")
        return
    if gate["status"] == "not-evaluated" and findings_status != "available":
        return
    if not task["analysisId"].strip():
        _schema_error(
            "task.analysisId is required when gate/findings evidence is "
            "evaluated"
        )
    if "revision" not in task or task["revision"] != candidate["commitSha"]:
        _schema_error(
            "verified task.revision matching candidate.commitSha is required "
            "when gate/findings evidence is evaluated"
        )


def _validate_condition(value, where):
    condition = _exact_keys(value, CONDITION_KEYS, where)
    _validate_string_fields(condition, CONDITION_KEYS, where)
    _nonempty_string(condition["metricKey"], f"{where}.metricKey")
    _nonempty_string(condition["status"], f"{where}.status")


def _validate_gate(value):
    gate = _exact_keys(value, GATE_KEYS, "gate")
    _enum(gate["status"], GATE_STATES, "gate.status")
    _string(gate["rawStatus"], "gate.rawStatus")
    for index, condition in enumerate(_array(gate["conditions"],
                                             "gate.conditions")):
        _validate_condition(condition, f"gate.conditions[{index}]")


def _validate_impact(value, where):
    impact = _exact_keys(value, IMPACT_KEYS, where)
    _validate_string_fields(impact, IMPACT_KEYS, where)


def _safe_finding_path(path):
    if not isinstance(path, str) or not path or path.startswith("/"):
        return False
    if "\\" in path or "\x00" in path:
        return False
    return ".." not in path.split("/")


def _validate_finding(value, where):
    finding = _exact_keys(value, FINDING_KEYS, where,
                          optional=("impacts",))
    _validate_string_fields(finding, ("key", "rule", "file", "message", "link"),
                            where)
    for key in ("key", "rule", "file", "message", "link"):
        if not finding[key]:
            _schema_error(f"{where}.{key} must not be empty")
    if not _safe_finding_path(finding["file"]):
        _schema_error(f"{where}.file must be a safe repository-relative path")
    _enum(finding["type"], FINDING_TYPES, f"{where}.type")
    _enum(finding["severity"], SEVERITIES, f"{where}.severity")
    if finding["line"] is not None:
        _integer(finding["line"], f"{where}.line", minimum=1)
    if "impacts" not in finding:
        return
    for index, impact in enumerate(_array(finding["impacts"],
                                          f"{where}.impacts")):
        _validate_impact(impact, f"{where}.impacts[{index}]")


def _validate_findings(value):
    _enum(value["findingsStatus"], FINDINGS_STATES, "findingsStatus")
    findings_total = _integer(value["findingsTotal"], "findingsTotal",
                              minimum=0)
    findings = _array(value["findings"], "findings")
    if findings_total != len(findings):
        raise ContractError(
            "findings-total-mismatch",
            f"findingsTotal {findings_total} does not match "
            f"{len(findings)} findings",
        )
    seen = set()
    for index, finding in enumerate(findings):
        _validate_finding(finding, f"findings[{index}]")
        key = finding["key"]
        if key in seen:
            raise ContractError(
                "duplicate-finding",
                f"duplicate finding identifier {key!r}",
            )
        seen.add(key)


def _validate_diagnostic(value, where):
    diagnostic = _exact_keys(value, DIAGNOSTIC_KEYS, where)
    _nonempty_string(diagnostic["code"], f"{where}.code")
    _enum(diagnostic["severity"], DIAGNOSTIC_SEVERITIES,
          f"{where}.severity")
    _nonempty_string(diagnostic["message"], f"{where}.message")


def _validate_diagnostics(value):
    for index, diagnostic in enumerate(_array(value, "diagnostics")):
        _validate_diagnostic(diagnostic, f"diagnostics[{index}]")


def _validate_limitations(value):
    limitations = _array(value, "limitations")
    if not limitations:
        _schema_error("limitations must disclose advisory semantics")
    for index, limitation in enumerate(limitations):
        _string(limitation, f"limitations[{index}]")


def validate_result(value):
    """Validate the versioned result schema and core semantic invariants."""
    _validate_identity(value)
    _exact_keys(value, TOP_LEVEL, "result")
    _enum(value["mode"], MODES, "mode")
    _enum(value["status"], set(STATUS_EXIT), "status")
    exit_code = _integer(value["exitCode"], "exitCode")
    if exit_code != STATUS_EXIT[value["status"]]:
        _schema_error(
            f"exitCode {exit_code} does not match status {value['status']!r}"
        )
    if value["advisory"] is not True:
        _schema_error("advisory must be true")
    _validate_generated_at(value["generatedAt"])
    _validate_candidate(value["candidate"])
    _validate_project(value["project"])
    _validate_submission(value["submission"])
    _validate_scope(value["scope"])
    _validate_capability(value["capability"])
    _validate_task(value["task"], value["candidate"])
    _validate_gate(value["gate"])
    _validate_findings(value)
    _validate_task_evidence(
        value["task"], value["gate"], value["findingsStatus"],
        value["candidate"],
    )
    _validate_diagnostics(value["diagnostics"])
    _validate_limitations(value["limitations"])
    return value


def _safe_relative_path(path):
    if not isinstance(path, str) or not path or path.startswith("/"):
        return False
    if "\\" in path or "\x00" in path:
        return False
    parts = path.split("/")
    return not any(part in ("", ".", "..") for part in parts)


def _safe_http_url(value):
    if not isinstance(value, str) or not value:
        return None
    try:
        parts = urlsplit(value)
        if (parts.scheme in ("http", "https") and parts.hostname
                and parts.username is None and parts.password is None):
            return urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))
    except ValueError:
        pass
    return None


def _safe_link(value):
    if not isinstance(value, str) or not value:
        return ""
    try:
        parts = urlsplit(value)
        if (parts.scheme not in ("http", "https") or not parts.hostname
                or parts.username is not None or parts.password is not None):
            return ""
        pairs = parse_qsl(parts.query, keep_blank_values=True)
        safe_pairs = [
            (key, "[redacted]" if key.lower() in SENSITIVE_QUERY else item)
            for key, item in pairs
        ]
        return urlunsplit((parts.scheme, parts.netloc, parts.path,
                           urlencode(safe_pairs), ""))
    except ValueError:
        return ""


def validate_target(prefix, target, candidate_sha):
    """Return a refusal reason for an unsafe/invalid isolated target, else None."""
    if (not isinstance(prefix, str) or not prefix or not prefix.endswith("-")
            or any(char.isspace() for char in prefix)):
        return "target namespace prefix must be nonempty and dash-suffixed"
    if not isinstance(target, str) or not target:
        return "isolated target branch is missing"
    lower = target.lower()
    if (target in ("main", "master") or lower.startswith("pull/")
            or "pullrequest" in lower):
        return "target must not be an official branch or pull-request target"
    if not target.startswith(prefix):
        return f"target must use reserved namespace {prefix!r}"
    if not isinstance(candidate_sha, str) or not re.fullmatch(
            r"^[a-f0-9]{12,40}$", candidate_sha):
        return "candidate commit SHA is missing or invalid"
    match = TARGET_SUFFIX.fullmatch(target[len(prefix):])
    if match is None:
        return "target must match <namespace><candidate-sha12>-<unique-run-id>"
    if match.group(1) != candidate_sha[:12]:
        return "target commit prefix does not match the candidate commit"
    run_id = match.group(2)
    if run_id == "0" * len(run_id):
        return "target unique run identifier must not be a placeholder"
    return None


def _report_issues(report):
    issues = []
    language = report["language"]
    if not _safe_relative_path(report["path"]):
        issues.append(f"{language} coverage path is unsafe")
    if report["status"] != "available":
        issues.append(f"{language} coverage is {report['status']}")
    elif report["bytes"] <= 0:
        issues.append(f"{language} coverage is empty")
    if (report["status"] == "available"
            and not SHA256.fullmatch(report["sha256"])):
        issues.append(f"{language} coverage digest is invalid")
    return issues


def _coverage_state(scope):
    issues = []
    reports = scope["reports"]
    if not reports:
        issues.append("no coverage reports were declared")
    for report in reports:
        issues.extend(_report_issues(report))
    if scope["coverage"] != "full":
        issues.append(f"declared coverage scope is {scope['coverage']}, not full")
    return not issues, issues


def remediation_decision(classification, finding_count, attempts_used,
                         max_attempts):
    """Bound remediation attempts without resetting the caller's budget."""
    if attempts_used is None and max_attempts is None:
        return None
    if attempts_used is None or max_attempts is None:
        raise ValueError("both attempts_used and max_attempts are required")
    if isinstance(attempts_used, bool) or not isinstance(attempts_used, int) \
            or attempts_used < 0:
        raise ValueError("attempts_used must be a non-negative integer")
    if isinstance(max_attempts, bool) or not isinstance(max_attempts, int) \
            or max_attempts < 1:
        raise ValueError("max_attempts must be a positive integer")
    eligible = (
        (classification == "findings" and finding_count > 0)
        or (classification == "gate-failed" and finding_count > 0)
    )
    result = {
        "eligible": eligible,
        "attemptsUsed": attempts_used,
        "maxAttempts": max_attempts,
        "attemptsRemaining": max(0, max_attempts - attempts_used),
    }
    if not eligible:
        result.update(
            decision="stop",
            reason="no scoped actionable analyzer findings to remediate",
        )
    elif attempts_used >= max_attempts:
        result.update(
            decision="exhausted",
            reason="remediation attempt budget exhausted; findings remain",
        )
    else:
        result.update(
            decision="fix",
            reason="scoped actionable findings remain within attempt budget",
        )
    return result


def _error_report(code, message, runner_exit_code=None):
    message = _redact(message)
    reason = {"code": code, "message": message}
    return {
        "adapter": {
            "name": "sonar-scan",
            "contract": CONTRACT,
            "schemaVersion": SCHEMA_VERSION,
            "advisoryOnly": True,
            "authoritative": False,
        },
        "advisory": True,
        "authoritative": False,
        "classification": "invalid",
        "status": "invalid",
        "exitCode": 1,
        "runnerExitCode": runner_exit_code,
        "runnerExitCodeMatches": None,
        "error": reason,
        "reasons": [reason],
        "summary": f"Invalid local Sonar result ({code}): {message}",
        "findings": [],
        "diagnostics": [],
        "limitations": [],
    }


def _expected_map(options):
    return {
        "commit": getattr(options, "expected_commit", None),
        "branch": getattr(options, "expected_branch", None),
        "baseline_branch": getattr(options, "expected_baseline_branch", None),
        "baseline_commit": getattr(options, "expected_baseline_commit", None),
        "project": getattr(options, "expected_project", None),
        "organization": getattr(options, "expected_organization", None),
        "host": getattr(options, "expected_host", None),
        "target": getattr(options, "expected_target", None),
    }


def _check_exit_and_provenance(data, expected, runner_exit_code, add):
    candidate = data["candidate"]
    baseline = candidate["baseline"]
    project = data["project"]
    if runner_exit_code is not None and runner_exit_code != data["exitCode"]:
        add(
            "invalid",
            "runner-exit-mismatch",
            f"runner exited {runner_exit_code} but result exitCode is "
            f"{data['exitCode']}",
        )
    commit_valid = SHA40.fullmatch(candidate["commitSha"]) is not None
    baseline_valid = SHA40.fullmatch(baseline["commitSha"]) is not None
    expected_commit = expected.get("commit")
    if expected_commit is not None and (
            not commit_valid or candidate["commitSha"] != expected_commit):
        add(
            "unavailable",
            "stale-candidate",
            f"result candidate {candidate['commitSha']!r} does not match "
            f"expected candidate {expected_commit!r}",
        )
    for key, actual, label in (
        ("branch", candidate["branch"], "candidate branch"),
        ("baseline_branch", baseline["branch"], "baseline branch"),
        ("baseline_commit", baseline["commitSha"], "baseline commit"),
        ("project", project["key"], "project"),
        ("organization", project["organization"], "organization"),
        ("host", project["hostUrl"], "host"),
        ("target", project["targetBranch"], "target"),
    ):
        wanted = expected.get(key)
        if wanted is not None and actual != wanted:
            add(
                "unavailable",
                "provenance-mismatch",
                f"result {label} {actual!r} does not match expected {wanted!r}",
            )
    return commit_valid, baseline_valid


def _check_candidate_fields(data, commit_valid, baseline_valid, pass_like,
                            add):
    candidate = data["candidate"]
    baseline = candidate["baseline"]
    project = data["project"]
    if not candidate["clean"] and pass_like:
        add("blocked", "dirty-candidate",
            "passed analysis cannot use a dirty working tree")
    if not pass_like:
        return
    if not commit_valid:
        add("blocked", "candidate-invalid",
            "candidate commit SHA must be a lowercase 40-character SHA")
    if not baseline_valid:
        add("blocked", "candidate-invalid",
            "baseline commit SHA must be a lowercase 40-character SHA")
    if not candidate["branch"].strip() or not baseline["branch"].strip():
        add("blocked", "candidate-invalid",
            "candidate and baseline branches are required")
    if not _safe_http_url(project["hostUrl"]):
        add("unavailable", "host-invalid",
            "project hostUrl must be an absolute http(s) URL without credentials")
    if not project["key"].strip() or not project["organization"].strip():
        add("blocked", "project-invalid",
            "project key and organization are required")


def _check_target(data, pass_like, add):
    project = data["project"]
    target = project["targetBranch"]
    if not (target or pass_like):
        return
    target_error = validate_target(
        project["namespacePrefix"], target, data["candidate"]["commitSha"]
    )
    if target_error:
        add("blocked", "unsafe-target", target_error)


def _check_preflight_mode(data, status, add):
    if status in ("gate-failed", "findings"):
        add("invalid", "preflight-inconsistent",
            "preflight result cannot claim an analysis gate or findings")
    submission = data["submission"]
    if submission["requested"] or submission["uploadAttempted"]:
        add("invalid", "preflight-inconsistent",
            "preflight result must not request or attempt upload")
    if data["task"] is not None:
        add("invalid", "preflight-inconsistent",
            "preflight result must not contain an analysis task")
    if data["gate"]["status"] != "not-evaluated":
        add("invalid", "preflight-inconsistent",
            "preflight result cannot evaluate a quality gate")
    if (data["findingsStatus"] != "not-evaluated"
            or data["findingsTotal"] != 0):
        add("invalid", "preflight-inconsistent",
            "preflight result cannot evaluate analyzer findings")
    capability = data["capability"]
    if any(value != "not-evaluated" for value in capability.values()):
        add("invalid", "preflight-inconsistent",
            "preflight result cannot evaluate cloud capability")


def _check_submit_submission(data, add):
    submission = data["submission"]
    if not (submission["requested"] and submission["uploadAttempted"]
            and submission["authConfigured"]):
        add("unavailable", "submission-inconsistent",
            "submitted analysis lacks requested/attempted/authenticated evidence")
    task = data["task"]
    if (task is None or not task["id"].strip()
            or not task["analysisId"].strip()
            or task["status"].upper() != "SUCCESS"):
        add("unavailable", "task-evidence-missing",
            "submitted analysis lacks a successful exact task/analysis id")


def _check_submit_passed(data, add):
    if data["gate"]["status"] != "passed":
        add("unavailable", "gate-evidence-inconsistent",
            "passed analysis requires a passing quality gate")
    if (data["findingsStatus"] != "available"
            or data["findingsTotal"] != 0):
        add("unavailable", "findings-evidence-inconsistent",
            "passed analysis requires available findings with total 0")


def _check_submit_findings(data, add):
    if data["gate"]["status"] != "passed":
        add("unavailable", "gate-evidence-inconsistent",
            "findings status requires a passing quality gate")
    if (data["findingsStatus"] != "available"
            or data["findingsTotal"] <= 0
            or not data["findings"]):
        add("unavailable", "findings-evidence-inconsistent",
            "findings status requires available nonempty findings")


def _check_submit_gate_failed(data, add):
    if data["gate"]["status"] not in ("failed", "warning"):
        add("unavailable", "gate-evidence-inconsistent",
            "gate-failed status requires failed or warning gate evidence")
    if data["findingsStatus"] != "available":
        add("unavailable", "findings-evidence-inconsistent",
            "gate-failed status requires available findings evidence")


def _check_submit_capability(data, add):
    capability = data["capability"]
    if capability["branchAnalysis"] != "eligible":
        add("unavailable", "capability-ineligible",
            "submitted analysis requires verified branch-analysis eligibility")


def _check_submit_mode(data, status, add):
    if status not in ("passed", "findings", "gate-failed"):
        return
    _check_submit_submission(data, add)
    _check_submit_capability(data, add)
    if status == "passed":
        _check_submit_passed(data, add)
    elif status == "findings":
        _check_submit_findings(data, add)
    else:
        _check_submit_gate_failed(data, add)


def _collect_issues(data, expected, runner_exit_code):
    issues = {"invalid": [], "blocked": [], "unavailable": []}

    def add(kind, code, message):
        issues[kind].append({"code": code, "message": _redact(message)})

    status = data["status"]
    mode = data["mode"]
    pass_like = status in ("passed", "gate-failed", "findings")
    coverage_complete, coverage_issues = _coverage_state(data["scope"])
    for issue in coverage_issues:
        add("unavailable", "coverage-incomplete", issue)
    commit_valid, baseline_valid = _check_exit_and_provenance(
        data, expected, runner_exit_code, add
    )
    _check_candidate_fields(data, commit_valid, baseline_valid, pass_like,
                            add)
    _check_target(data, pass_like, add)
    if mode == "preflight":
        _check_preflight_mode(data, status, add)
    else:
        _check_submit_mode(data, status, add)
    return issues, coverage_complete


def _add_unavailable_candidates(codes, consider):
    if "stale-candidate" in codes:
        consider("stale-candidate")
    if "provenance-mismatch" in codes:
        consider("provenance-mismatch")
    if "coverage-incomplete" in codes:
        consider("incomplete-coverage")
    consider("unavailable")


def _add_issue_candidates(issues, consider):
    if issues["invalid"]:
        consider("invalid")
    blocked_codes = {item["code"] for item in issues["blocked"]}
    if "unsafe-target" in blocked_codes:
        consider("unsafe-target")
    if blocked_codes - {"unsafe-target"}:
        consider("blocked")
    unavailable_codes = {item["code"] for item in issues["unavailable"]}
    if unavailable_codes:
        _add_unavailable_candidates(unavailable_codes, consider)


def _status_candidate(status, mode, issues):
    if status == "invalid":
        return "invalid"
    if status == "blocked":
        return "blocked"
    if status == "unavailable":
        codes = {item["code"] for item in issues["unavailable"]}
        if "coverage-incomplete" in codes:
            return "incomplete-coverage"
        return "unavailable"
    if status == "gate-failed":
        return "gate-failed"
    if status == "findings":
        return "findings"
    if status != "passed":
        return None
    if any(issues.values()):
        return None
    return "preflight-ready" if mode == "preflight" else "analysis-passed"


def _classify(status, mode, issues):
    candidates = []

    def consider(classification):
        candidates.append((
            CLASS_RANK[classification],
            CLASS_ORDER[classification],
            classification,
        ))

    _add_issue_candidates(issues, consider)
    status_candidate = _status_candidate(status, mode, issues)
    if status_candidate is not None:
        consider(status_candidate)
    if not candidates:
        consider("unavailable")
    return min(candidates, key=lambda item: (item[0], item[1]))[2]


def _safe_finding(finding):
    line = finding["line"]
    item = {
        "key": finding["key"],
        "rule": finding["rule"],
        "type": finding["type"],
        "severity": finding["severity"],
        "file": finding["file"],
        "line": line,
        "message": _redact(finding["message"]),
        "link": _safe_link(finding["link"]),
        "location": f"{finding['file']}:{line}" if line is not None
                    else finding["file"],
    }
    if "impacts" in finding:
        item["impacts"] = finding["impacts"]
    return item


def _safe_findings(findings):
    return [_safe_finding(finding) for finding in findings]


def _safe_diagnostics(diagnostics):
    return [
        {
            "code": item["code"],
            "severity": item["severity"],
            "message": _redact(item["message"]),
        }
        for item in diagnostics
    ]


def _collect_reasons(issues):
    reasons = []
    for kind in ("invalid", "blocked", "unavailable"):
        for item in issues[kind]:
            reasons.append({"kind": kind, **item})
    return reasons


def _classification_summary(classification, data, short_sha, branch,
                            target_name, gate):
    if classification == "preflight-ready":
        return (
            f"Advisory preflight ready for {short_sha} on {branch} with full "
            "coverage; no cloud analysis ran."
        )
    if classification == "analysis-passed":
        return (
            f"Advisory local analysis passed for {short_sha} on {branch} at "
            f"{target_name}; gate {gate['rawStatus'] or gate['status']}; "
            "0 findings. Not authoritative PR evidence."
        )
    if classification == "findings":
        return (
            f"Advisory local analysis returned {data['findingsTotal']} "
            f"finding(s) for {short_sha} at {target_name}; gate {gate['status']}."
        )
    if classification == "gate-failed":
        return (
            f"Advisory local quality gate {gate['rawStatus'] or gate['status']} "
            f"for {short_sha} at {target_name}; "
            f"{data['findingsTotal']} finding(s)."
        )
    return None


def _detail_text(items):
    return "; ".join(item["message"] for item in items[:3])


def _report_summary(classification, data, reasons, diagnostics, remediation):
    short_sha = data["candidate"]["commitSha"][:12] or "<unknown>"
    branch = data["candidate"]["branch"] or "<unknown>"
    target_name = data["project"]["targetBranch"] or "<none>"
    gate = data["gate"]
    summary = _classification_summary(
        classification, data, short_sha, branch, target_name, gate
    )
    if summary is None and classification in ("blocked", "unsafe-target"):
        summary = (
            f"Local Sonar preflight blocked for {short_sha}: "
            f"{_detail_text(reasons)}"
        )
    elif summary is None:
        detail = _detail_text(reasons)
        if not detail:
            detail = _detail_text([
                {"message": f"{item['code']}: {item['message']}"}
                for item in diagnostics
            ]) or "no trustworthy local evidence"
        summary = (
            f"Local Sonar evidence {classification} for {short_sha}: {detail}. "
            "No pass is claimed."
        )
    if remediation and remediation["decision"] == "exhausted":
        summary += (
            f" Remediation exhausted after {remediation['attemptsUsed']}/"
            f"{remediation['maxAttempts']} attempt(s)."
        )
    return summary


def evaluate_result(data, expected=None, runner_exit_code=None,
                    fix_attempts=None, max_fix_attempts=None):
    """Validate and evaluate a result document into an advisory report."""
    validate_result(data)
    expected = expected or {}
    issues, coverage_complete = _collect_issues(
        data, expected, runner_exit_code
    )
    classification = _classify(data["status"], data["mode"], issues)
    exit_code = CLASS_EXIT[classification]
    remediation = remediation_decision(
        classification, data["findingsTotal"], fix_attempts, max_fix_attempts
    )
    if remediation and remediation["decision"] == "exhausted":
        exit_code = 6
    safe_findings = _safe_findings(data["findings"])
    diagnostics = _safe_diagnostics(data["diagnostics"])
    reasons = _collect_reasons(issues)
    summary = _report_summary(
        classification, data, reasons, diagnostics, remediation
    )
    return {
        "adapter": {
            "name": "sonar-scan",
            "contract": CONTRACT,
            "schemaVersion": SCHEMA_VERSION,
            "advisoryOnly": True,
            "authoritative": False,
        },
        "advisory": True,
        "authoritative": False,
        "classification": classification,
        "status": data["status"],
        "resultStatus": data["status"],
        "exitCode": exit_code,
        "resultExitCode": data["exitCode"],
        "runnerExitCode": runner_exit_code,
        "runnerExitCodeMatches": (
            None if runner_exit_code is None
            else runner_exit_code == data["exitCode"]
        ),
        "summary": summary,
        "mode": data["mode"],
        "candidate": data["candidate"],
        "project": data["project"],
        "submission": data["submission"],
        "capability": data["capability"],
        "scope": {
            "coverage": data["scope"]["coverage"],
            "complete": coverage_complete,
            "reports": data["scope"]["reports"],
        },
        "task": data["task"],
        "gate": data["gate"],
        "findingsStatus": data["findingsStatus"],
        "findingsTotal": data["findingsTotal"],
        "findings": safe_findings,
        "diagnostics": diagnostics,
        "reasons": reasons,
        "limitations": [_redact(item) for item in data["limitations"]],
        "remediation": remediation,
    }


MAX_RESULT_BYTES = 5 * 1024 * 1024


def _inside(root, path):
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _resolve_result_path(repo_root, result_path):
    root = Path(repo_root).resolve()
    if not root.is_dir():
        raise ContractError(
            "repo-root-invalid",
            f"repository root is not a directory: {repo_root}",
        )
    candidate = Path(result_path)
    if ".." in candidate.parts:
        raise ContractError(
            "unsafe-result-path",
            "result path must not traverse parent directories",
        )
    resolved = (candidate if candidate.is_absolute()
                else root / candidate).resolve()
    if not _inside(root, resolved):
        raise ContractError(
            "unsafe-result-path",
            "result path must stay within the repository root",
        )
    return resolved


def _read_json_file(path):
    try:
        if not path.is_file():
            raise ContractError(
                "result-missing", f"result file not found: {path.name}"
            )
        if path.stat().st_size > MAX_RESULT_BYTES:
            raise ContractError(
                "result-too-large", "result JSON exceeds 5 MiB"
            )
        return path.read_text(encoding="utf-8")
    except OSError as error:
        raise ContractError(
            "result-unreadable",
            f"could not read result: {error.__class__.__name__}",
        ) from None


def _read_result(result_path, repo_root):
    if result_path == "-":
        raw = sys.stdin.read()
    else:
        raw = _read_json_file(_resolve_result_path(repo_root, result_path))
    try:
        return json.loads(raw)
    except (ValueError, TypeError) as error:
        raise ContractError(
            "malformed-json", f"result is not valid JSON: {error}"
        ) from None


def _parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--result", required=True,
                        help="Result JSON path within --repo-root, or - for stdin")
    parser.add_argument("--repo-root", default=".",
                        help="Repository root containing the result path")
    parser.add_argument("--runner-exit-code", type=int)
    parser.add_argument("--expected-commit")
    parser.add_argument("--expected-branch")
    parser.add_argument("--expected-baseline-branch")
    parser.add_argument("--expected-baseline-commit")
    parser.add_argument("--expected-project")
    parser.add_argument("--expected-organization")
    parser.add_argument("--expected-host")
    parser.add_argument("--expected-target")
    parser.add_argument("--fix-attempts", type=int)
    parser.add_argument("--max-fix-attempts", type=int)
    return parser.parse_args(argv)


def main(argv=None):
    options = _parse_args(argv)
    if ((options.fix_attempts is None) != (options.max_fix_attempts is None)):
        report = _error_report(
            "invalid-arguments",
            "--fix-attempts and --max-fix-attempts must be supplied together",
            options.runner_exit_code,
        )
        print(json.dumps(report, indent=2))
        return report["exitCode"]
    try:
        data = _read_result(options.result, options.repo_root)
        report = evaluate_result(
            data,
            expected=_expected_map(options),
            runner_exit_code=options.runner_exit_code,
            fix_attempts=options.fix_attempts,
            max_fix_attempts=options.max_fix_attempts,
        )
    except ContractError as error:
        report = _error_report(error.code, error.message,
                               options.runner_exit_code)
    except ValueError as error:
        report = _error_report("invalid-arguments", str(error),
                               options.runner_exit_code)
    print(json.dumps(report, indent=2))
    return report["exitCode"]


if __name__ == "__main__":
    sys.exit(main())
