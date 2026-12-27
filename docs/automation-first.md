# Automation-first engineering policy

Repeatable setup, provisioning, deployment, validation and cleanup must use
existing Nx targets, shared workflows or composite actions, and tested
idempotent scripts. New routine manual steps, application-specific workflow
duplication and one-off copy/paste procedures are prohibited unless an owner
approves and documents the exception.

Legitimate exceptions are human review and merge, protected-environment
approval, initial secret or configuration setup, and explicitly authorized live
resource operations.
