<!--
Sync Impact Report
Version change: not previously ratified → 1.0.0 (initial adoption)
Modified principles: none
Added sections: Core Principles; Privacy and Security; Delivery and Quality; Governance
Removed sections: none
Follow-up TODOs: TODO(RATIFICATION_DATE): original adoption date is not recorded.
-->
# Readline Constitution

## Core Principles

### I. Bilingual Experience
Every public publishing capability MUST support Portuguese (`pt`) and English (`en`) consistently across routes, metadata, feeds, and language availability. An English revision MUST retain its Portuguese source revision so editors can identify stale translations. Public interfaces MUST make unavailable language versions clear rather than imply that they exist.

### II. Editorial Control and Publication Integrity
Authors MUST be able to draft, revise, review, translate, approve, publish, and withdraw content through an explicit editorial workflow. Only approved publication snapshots may be visible to anonymous visitors. Changes to drafts MUST NOT silently alter an already published snapshot, and withdrawal MUST remove the content from public discovery surfaces.

### III. Private Studio and Least Privilege
The editorial studio and its metrics MUST be accessible only to the provisioned owner. Database policies and server-side authorization MUST enforce this boundary; hiding a route or control in the interface is insufficient. Administrative credentials and provider tokens MUST remain server-side and MUST NOT appear in public bundles, logs, or published content.

### IV. Verifiable Changes
Changes to publication rules, authorization, translations, integrations, or data workflows MUST include focused automated coverage at the layer that enforces the behavior. Tests MUST verify both permitted and denied access where a privacy boundary is involved. Before merging a change, contributors MUST run the relevant available checks and report any check that could not run with its reason.

### V. Simple and Observable Operations
Implementation MUST use the existing stack and patterns unless a documented requirement justifies a change. Background work, external AI or search usage, and publishing integrations MUST expose enough status and accounting information for the owner to understand outcomes, failures, and estimated costs. Retries and repeated requests MUST avoid duplicate editorial or publishing effects where the operation can be made idempotent.

## Privacy and Security

Public routes, feeds, and sitemaps MUST expose only active published snapshots. Drafts, editorial notes, private metrics, OAuth state, access tokens, and service credentials MUST be protected by server-side authorization and least-privilege database policies. External-source material used for editorial review MUST remain attributable to its source. Any real external publication action MUST require an explicit owner action in the studio.

## Delivery and Quality

The supported application stack is the existing Next.js, TypeScript, and Supabase implementation, using the Node.js and npm versions declared by the project. Schema and policy changes MUST be delivered as ordered Supabase migrations. User-visible copy and publishing behavior MUST preserve the `pt` and `en` experience. Documentation MUST be updated when setup, security boundaries, or operational procedures change. Verification MUST use the relevant project checks; integration and end-to-end checks MUST only run when their required services and credentials are available.

## Governance

This constitution governs product and engineering decisions for Readline. Amendments MUST update this document and its version metadata. A new constitution starts at `1.0.0`; subsequent versions follow semantic versioning: MAJOR for incompatible governance changes, MINOR for new principles or materially expanded requirements, and PATCH for clarifications that do not change obligations. The original ratification date MUST be recorded when known; until then, the explicit TODO below remains. The last-amended date MUST reflect the date of each amendment. Every change review MUST assess compliance with these principles, and any exception MUST state its rationale and scope in the change record.

**Version**: 1.0.0 | **Ratified**: TODO(RATIFICATION_DATE): original adoption date is not recorded. | **Last Amended**: 2026-12-11
