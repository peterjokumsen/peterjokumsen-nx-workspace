#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
Usage:
  pages-publication.sh guard <repository> <source-run-id> <source-run-attempt> <workflow-file> <output-file>
  pages-publication.sh resolve-artifact <repository> <workflow-run-id> <current-attempt> <publish-job-name> <expected-artifact-id> <expected-artifact-name> <output-file>
EOF
}

fail() {
  echo "error: $*" >&2
  exit 1
}

valid_timestamp() {
  local value="$1"
  [[ "$value" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || return 1
  local normalized
  normalized="$(date -u -d "$value" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)" || return 1
  [[ "$normalized" == "$value" ]]
}

guard() {
  [[ $# -eq 5 ]] || {
    usage; exit 2
  }
  local repo="$1" source_run_id="$2" source_run_attempt="$3" workflow="$4" output="$5"
  [[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "invalid repository: $repo"
  [[ "$source_run_id" =~ ^[1-9][0-9]*$ ]] || fail "invalid source run id: $source_run_id"
  [[ "$source_run_attempt" =~ ^[1-9][0-9]*$ ]] || fail "invalid source run attempt: $source_run_attempt"
  [[ "$workflow" =~ ^[A-Za-z0-9._-]+$ ]] || fail "invalid workflow file: $workflow"
  [[ -n "$output" ]] || fail "output file is required"

  local api_path runs_json latest_run_id latest_run_attempt
  api_path="repos/${repo}/actions/workflows/${workflow}/runs?branch=main&event=push&status=success&per_page=1"
  runs_json="$(gh api "$api_path")" || fail "failed to resolve the latest trusted main source run"
  latest_run_id="$(jq -r '.workflow_runs[0].id // empty' <<<"$runs_json")"
  latest_run_attempt="$(jq -r '.workflow_runs[0].run_attempt // empty' <<<"$runs_json")"
  if [[ -z "$latest_run_id" || -z "$latest_run_attempt" ]]; then
    fail "no successful trusted main source run was found"
  fi
  if [[ ! "$latest_run_id" =~ ^[1-9][0-9]*$ || ! "$latest_run_attempt" =~ ^[1-9][0-9]*$ ]]; then
    fail "latest trusted main source run metadata is invalid"
  fi
  if [[ "$latest_run_id" != "$source_run_id" || "$latest_run_attempt" != "$source_run_attempt" ]]; then
    echo "skip_publication=true" >>"$output"
    echo "Source run ${source_run_id} attempt ${source_run_attempt} is not the latest successful trusted main run (${latest_run_id} attempt ${latest_run_attempt}); skipping Pages publication." >&2
    return 0
  fi
  echo "skip_publication=false" >>"$output"
  echo "Source run ${source_run_id} attempt ${source_run_attempt} is the latest successful trusted main run."
}

artifact_matches_identity() {
  local artifacts="$1" expected_id="$2" expected_name="$3" run_id="$4"
  jq -c --arg id "$expected_id" --arg name "$expected_name" --argjson run "$run_id" '
    [ .[] | (.artifacts // [])[]?
      | select(($id == "" or ((.id | tostring) == $id))
          and ($name == "" or .name == $name)
          and ((.workflow_run.id // $run) == $run)
          and (.expired == false)
          and ((.size_in_bytes // 0) > 0)) ] as $matches
    | if ($matches | length) == 1 then $matches[0]
      elif ($matches | length) > 1 then error("multiple Pages artifacts matched the expected identity")
      else empty end
  ' <<<"$artifacts"
}

resolve_publish_window() {
  local repo="$1" run_id="$2" current_attempt="$3" job_name="$4" lookback="$5"
  RESOLVED_STARTED=""
  RESOLVED_COMPLETED=""
  local minimum=$((current_attempt - lookback + 1))
  if ((minimum < 1)); then
    minimum=1
  fi
  local attempt="$current_attempt"
  while ((attempt >= minimum)); do
    local jobs job_info
    jobs="$(gh api "repos/${repo}/actions/runs/${run_id}/attempts/${attempt}/jobs?per_page=100")" ||
      fail "failed to read jobs for workflow run ${run_id} attempt ${attempt}"
    job_info="$(jq -r --arg name "$job_name" --argjson attempt "$attempt" '
      [ (.jobs // [])[]
        | select(.name == $name and .conclusion == "success"
            and ((.run_attempt == null) or (.run_attempt == $attempt))) ] as $matches
      | if ($matches | length) == 0 then empty
        elif ($matches | length) > 1 then error("multiple successful publish jobs in one attempt")
        else "\($matches[0].started_at // "")\t\($matches[0].completed_at // "")" end
    ' <<<"$jobs")" || fail "publish job metadata for run ${run_id} attempt ${attempt} is invalid or ambiguous"
    if [[ -n "$job_info" ]]; then
      IFS=$'\t' read -r RESOLVED_STARTED RESOLVED_COMPLETED <<<"$job_info"
      valid_timestamp "$RESOLVED_STARTED" || fail "publish job start timestamp is invalid for run ${run_id} attempt ${attempt}"
      valid_timestamp "$RESOLVED_COMPLETED" || fail "publish job completion timestamp is invalid for run ${run_id} attempt ${attempt}"
      [[ "$RESOLVED_STARTED" < "$RESOLVED_COMPLETED" || "$RESOLVED_STARTED" == "$RESOLVED_COMPLETED" ]] ||
        fail "publish job timestamps are inconsistent for run ${run_id} attempt ${attempt}"
      return 0
    fi
    attempt=$((attempt - 1))
  done
  return 1
}

artifact_matches_publish_window() {
  local artifacts="$1" run_id="$2" started="$3" completed="$4"
  jq -c --argjson run "$run_id" --arg started "$started" --arg completed "$completed" '
    [ .[] | (.artifacts // [])[]?
      | select((.name // "") | test("^github-pages-[0-9]+$"))
      | select((.workflow_run.id // $run) == $run)
      | select(.expired == false)
      | select((.created_at // "") | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))
      | select(.created_at >= $started and .created_at <= $completed)
      | select((.size_in_bytes // 0) > 0) ] as $matches
    | if ($matches | length) == 1 then $matches[0]
      elif ($matches | length) > 1 then error("multiple Pages artifacts were created during one publish job window")
      else empty end
  ' <<<"$artifacts"
}

write_artifact_outputs() {
  local artifact="$1" output="$2"
  local id name size
  id="$(jq -r '.id // empty' <<<"$artifact")"
  name="$(jq -r '.name // empty' <<<"$artifact")"
  size="$(jq -r '.size_in_bytes // 0' <<<"$artifact")"
  [[ "$id" =~ ^[1-9][0-9]*$ ]] || fail "resolved Pages artifact id is invalid"
  [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || fail "resolved Pages artifact name is invalid"
  [[ "$size" =~ ^[1-9][0-9]*$ ]] || fail "resolved Pages artifact size is invalid"
  {
    echo "pages_artifact_id=${id}"
    echo "pages_artifact_name=${name}"
    echo "pages_artifact_size_bytes=${size}"
  } >>"$output"
  echo "Verified uploaded Pages artifact ${name} (${id}, ${size} bytes)."
}

resolve_artifact() {
  [[ $# -eq 7 ]] || {
    usage; exit 2
  }
  local repo="$1" run_id="$2" current_attempt="$3" job_name="$4"
  local expected_id="$5" expected_name="$6" output="$7"
  [[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "invalid repository: $repo"
  [[ "$run_id" =~ ^[1-9][0-9]*$ ]] || fail "invalid workflow run id: $run_id"
  [[ "$current_attempt" =~ ^[1-9][0-9]*$ ]] || fail "invalid workflow run attempt: $current_attempt"
  [[ -n "$job_name" ]] || fail "publish job name is required"
  [[ -z "$expected_id" || "$expected_id" =~ ^[1-9][0-9]*$ ]] || fail "invalid expected Pages artifact id: $expected_id"
  [[ -z "$expected_name" || "$expected_name" =~ ^[A-Za-z0-9._-]+$ ]] || fail "invalid expected Pages artifact name: $expected_name"
  [[ -n "$output" ]] || fail "output file is required"

  local poll_attempts="${PAGES_ARTIFACT_POLL_ATTEMPTS:-12}"
  local poll_interval="${PAGES_ARTIFACT_POLL_INTERVAL:-5}"
  local attempt_lookback="${PAGES_ARTIFACT_ATTEMPT_LOOKBACK:-20}"
  if [[ ! "$poll_attempts" =~ ^[1-9][0-9]*$ ]] || ((poll_attempts > 60)); then
    fail "PAGES_ARTIFACT_POLL_ATTEMPTS must be between 1 and 60"
  fi
  if [[ ! "$poll_interval" =~ ^[0-9]+$ ]] || ((poll_interval > 60)); then
    fail "PAGES_ARTIFACT_POLL_INTERVAL must be between 0 and 60 seconds"
  fi
  if [[ ! "$attempt_lookback" =~ ^[1-9][0-9]*$ ]] || ((attempt_lookback > 50)); then
    fail "PAGES_ARTIFACT_ATTEMPT_LOOKBACK must be between 1 and 50"
  fi

  local expected_identity=false
  if [[ -n "$expected_id" || -n "$expected_name" ]]; then
    expected_identity=true
  fi

  local last_error="" poll artifacts selected
  for ((poll = 1; poll <= poll_attempts; poll++)); do
    last_error=""
    if ! artifacts="$(gh api --paginate --slurp "repos/${repo}/actions/runs/${run_id}/artifacts?per_page=100")"; then
      last_error="artifact list request failed"
    else
      if [[ "$expected_identity" == "true" ]]; then
        selected="$(artifact_matches_identity "$artifacts" "$expected_id" "$expected_name" "$run_id")" ||
          fail "Pages artifact metadata matched the expected identity ambiguously"
      else
        selected=""
        if resolve_publish_window "$repo" "$run_id" "$current_attempt" "$job_name" "$attempt_lookback"; then
          selected="$(artifact_matches_publish_window "$artifacts" "$run_id" "$RESOLVED_STARTED" "$RESOLVED_COMPLETED")" ||
            fail "Pages artifact metadata matched the publish job window ambiguously"
        else
          last_error="no successful publish job was found in the bounded attempt window"
        fi
      fi
      if [[ -n "$selected" ]]; then
        write_artifact_outputs "$selected" "$output"
        return 0
      fi
      if [[ -z "$last_error" ]]; then
        last_error="Pages artifact is not yet visible in workflow run ${run_id}"
      fi
    fi
    if ((poll < poll_attempts)); then
      sleep "$poll_interval"
    fi
  done
  fail "Pages artifact was not available after ${poll_attempts} attempts: ${last_error}"
}

command="${1:-}"
if [[ -z "$command" ]]; then
  usage
  exit 2
fi
shift
case "$command" in
guard)
  guard "$@"
  ;;
resolve-artifact)
  resolve_artifact "$@"
  ;;
*)
  usage
  fail "unsupported command: $command"
  ;;
esac
