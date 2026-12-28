# Family Quest architecture and delivery docs

Status: **proposed / conditional** planning artifacts produced for issue
[#244](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/244).
Nothing in these documents provisions cloud resources, provisions Google
credentials, changes workflows or authorizes paid services.

- [ADR-001: Free-tier hosting, identity and API architecture](adr-001-free-tier-hosting-identity-api.md)
- [R0 conditional cost model](r0-cost-model.md)
- [Domain contracts, transitions, authorization and error contract](domain-contracts.md)
- [Identity, authorization and invitation API](identity-api.md)
- [Google Sheets repository adapter and recovery design](sheets-repository.md)
- [Operational runbook and local staging setup](operations-runbook.md)

Related work: epic
[#239](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/239),
PWA scaffold [#245](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/245),
deployment/CI integration [#247](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/247),
Sheets persistence [#248](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/248),
identity/invitations [#249](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/249),
operational validation [#257](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/257)
and owner-authorized provisioning
[#258](https://github.com/peterjokumsen/peterjokumsen-nx-workspace/issues/258).

Local development with deterministic synthetic fixtures and mock repositories
remains unblocked while the owner decisions listed in ADR-001 are resolved.

Deployment/CI integration and fail-closed rollout gates are documented in
[Deployment and CI integration](deployment-ci.md).
