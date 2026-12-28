# Family Quest architecture and delivery docs

Status: **canonical schema v3 and request-only content architecture documented;
local synthetic implementation and tests only.** Nothing in these documents
provisions cloud resources, provisions Google credentials, modifies live
spreadsheets, changes workflows or authorizes paid services.

- [ADR-001: Free-tier hosting, identity and API architecture](adr-001-free-tier-hosting-identity-api.md)
- [R0 conditional cost model](r0-cost-model.md)
- [Domain contracts and request queue](domain-contracts.md)
- [Identity, authorization and API](identity-api.md)
- [Canonical Google Sheets repository and schema v3](sheets-repository.md)
- [Schema reconciliation plan for staging and production](schema-reconciliation.md)
- [UI, request indicators and preferences](mvp-ui.md)
- [Operational runbook and local staging setup](operations-runbook.md)
- [Deployment and CI integration](deployment-ci.md)

Related work: epic
[#239](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/239),
PWA scaffold [#245](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/245),
deployment/CI integration [#247](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/247),
canonical Sheets/request architecture [#248](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/248)
and [#318](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/318),
identity/invitations [#249](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/249),
request queue [#259](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/259),
operational validation [#257](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/257)
and owner-authorized provisioning
[#258](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/258).

ChatGPT maintains canonical family content in the private Google Sheets/Drive
workbooks; the application reads canonical content and submits all changes to
the `Requests` queue. Local development with deterministic synthetic fixtures
and mock repositories remains credential-free.
