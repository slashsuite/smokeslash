# 0012 Automatic package releases

Date 2026-12-29
Status Accepted

## Context

[The Bun package](0007-bun-package.md) includes the CLI and modules from several
private projects. A tag-only workflow left merged features unpublished. Versioning
only the CLI directory would miss changes to the packaged modules.

## Decision

Serialize pushes to main in `release.yml`. Run the reusable CI workflow on the event
SHA with read-only cache access. Standalone CI owns cache writes and PixelSlash uploads.
Recheck the main head immediately before publication. A newer head includes the skipped
commits. Once publication starts, finish recording its original SHA.

Use Nx Release for one package. Filter its parsed commits by archive inputs before
selecting the bump and rendering notes. A lockfile-only commit counts as shared.
For a mixed commit the other paths decide, so an unpackaged app dependency
update and its lockfile change stay out of the release. The pinned Nx internal commit and semver
helpers need the fixture tests on upgrades. The first range starts after
`5178fa62158a0e5fae479fa939afa73e5ce3edd3`, the verified source of `0.1.0`.
Pin its npm integrity and recognize the historical staging placeholder separately.
Use the private manifest as the version fallback only for that first range.
Thereafter use the latest verified `v{version}` tag. Update the manifest, Bun lock
and changelog only in the disposable checkout.

Force the packaged consumer tests with PostgreSQL 18. Publish their single archive
with npm trusted publishing and provenance. The publisher must authorize
`slashsuite/smokeslash`, `release.yml`, environment `npm` and publish access.
Restrict that GitHub environment to the main branch. Only the publication job
can request an OIDC token. Separate jobs can create a tag and GitHub release
with the repository token after the registry download matches the tested bytes.

## Alternatives

Manual tags require a separate release decision. Committing generated versions
to main requires another push and a second CI cycle. Both complicate recovery
when npm has already accepted a version.

## Consequences

A later run reconciles an interrupted publication before planning a new version.
It verifies the registry integrity, downloaded bytes, signed provenance from the
main release workflow and source SHA. It checks the expected bump for a missing
tag or release and creates only the missing records. Check the full set of tag names
against npm versions. Check the target SHA of the latest tag and, for recovery,
the preceding tag against provenance. Conflicts stop the run. Resolve access denials in repository or publisher
settings. Never move a tag, overwrite a version or substitute a long-lived token.

To stop automatic publication, revert the automation through a pull request.
Keep the published versions, tags and release notes. Ship corrections as a new version.
