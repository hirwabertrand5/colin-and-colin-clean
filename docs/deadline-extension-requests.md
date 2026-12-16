# Deadline extension requests

Only Managing Director, Managing Partner and Executive Assistant users can amend or revoke matter deadlines directly. Other users who can work on the matter request an extension from the Key Action's **Request extension** button. The form fills the matter, Key Action and current deadline from the workspace; the requester supplies the reason, proposed date/time and risk confirmation.

Approvers receive an in-app notification and an email with a link to the request. They can approve and apply the proposal immediately, approve one-use access for the original requester, or reject with a reason. Approval and rejection outcomes also reach the requester in both channels. Extension correspondence is transactional and independent of optional alert preferences; the existing provider configuration and recipient rollout allowlist still apply.

An approved request always applies its stored date and reason to its own Key Action using Fixed Deadline mode. Request payloads cannot broaden the grant to another action, requester, date or downstream schedule. Direct amendments retain the existing Standard and Fixed modes. Rescheduling an existing matter or publishing template changes that reschedule existing actions also requires deadline authority.

Requests retain the original workflow, template, deadline and amendment revision. Changed deadlines, replaced/deleted/completed actions and expired proposals require a new request. Repeated sends and decision/application retries are safe. Decisions, requested deadline changes, audit records and notification outbox records commit in one transaction. Handled request notifications become read/opened for all original approvers, while remaining in history.

The request collection and its partial unique index are created through the normal Mongoose model initialization. There is no change to existing deadline history.

Run `npm.cmd --prefix colin-backend run verify:deadline-extensions` after the frontend production build. Verification uses a disposable local MongoDB replica set, real API routes, the production browser bundle and a fake email provider. It checks permissions, request/decision validation, trusted automatic fields, duplicate/concurrent requests, stale approvals, exact one-use access, transaction rollback, both approval paths, rejection, email recipients and delivery processing, notification links, refresh persistence and the mobile modal. Screenshots are written under `node_modules/.cache/deadline-extension-requests`.
