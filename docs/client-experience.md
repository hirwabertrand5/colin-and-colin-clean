# Client Experience

The operating workspace is `/client-experience`. Management opens it through **Clients & Business Development → Client Experience**. Other authorized staff have a direct sidebar entry. Matters and prospects contain a Client Experience tab that filters the same records to the selected engagement.

The workspace has Overview, Feedback Links, Responses, and Follow-Up Actions. Its native questionnaires are independent of intake and Google Forms. General, mid-matter, and completion surveys ask for overall experience (1–5), recommendation, future instruction, and optional comments. The lost-prospect questionnaire retains the existing reason categories and comments.

## Receiving email

Client invitations, reminders and receipts go to the email on the invitation. If the invitation has no email, share the private link directly. The firm still receives the feedback summary. The default summary inbox is **info@colinandcolin.com**. A coordinator can change it under **Client Experience → Settings → Feedback receiving email**. Intake uses its own settings.

The first settings lookup replaces the former test inbox with the firm address and preserves other configured inboxes. Previously queued messages redirected to the test inbox are suppressed. Previously sent invitations are never automatically reissued as part of the switch.

## Invitations and responses

- Generate a private invitation, choose its questionnaire and reviewer, and set a validity of 1–30 days. The client email is optional when sharing a copied link.
- Copy the link or compose and send an invitation through the existing configured email provider. Email status is separate from link and review status.
- Only the initial generation and explicit regeneration return the raw link. Regeneration invalidates the previous link and clears its draft. Submitted responses remain immutable.
- Public forms require no client account. Drafts save automatically, with revision checks for conflicting tabs. An expired, revoked, replaced, or submitted invitation cannot accept another response.
- Submission stores the response, queues its receiving summary/client receipt, writes the in-app notification, and records activity in one database transaction. The existing email worker retries temporary failures. Staff can inspect delivery status and retry failed notifications.
- Ratings at or below the configured threshold, negative recommendation/future-instruction answers, and lost-prospect service concerns create a follow-up and red flag. Reviews require an owner and deadline for follow-up and a resolution before closing it. Complaints are recorded only when a reviewer explicitly selects that option.
- Upcoming/overdue follow-up notifications are deduplicated by response, deadline, revision, and threshold. Reassigning a follow-up grants its new owner access to the response.

Coordinators can see all feedback. Other staff can access invitations they created, invitations they review, follow-ups assigned to them, and feedback on their assigned matters. Public responses never include staff identities, other matters, saved feedback after final submission, or raw token hashes.

## Deleting feedback

- Under **Feedback Links**, the creator or a coordinator can delete an unanswered invitation. The URL stops working and the saved draft is cleared. Use **Revoke** instead to keep the invitation visible for later regeneration.
- Under **Responses** or **Overview**, a coordinator can delete a response and its invitation together. The same action is available for resolved items under **Follow-Up Actions** and **Red Flags**. Reports and counts update after deletion.
- Resolve outstanding follow-ups, red flags and complaints first. Completion invitations remain protected while a matter is awaiting closure. Internal assessments stay with their prospects.
- The confirmation names the client and questionnaire. Deletion retains the records and actor in the audit history, cancels pending feedback mail and leaves completed tasks and the complaint register intact. Previously delivered emails cannot be recalled. Deleting an automatic invitation does not cause it to be sent again.

## Configuration and deployment

Deploy the backend before the frontend so the API accepts submissions without a notice checkbox. Existing `PUBLIC_CLIENT_URL`, `RESEND_API_KEY`, `EMAIL_FROM`, and optional `EMAIL_REPLY_TO` settings apply. As with intake, submission transactions require MongoDB replica-set support. Native invitation links use `/feedback/form/:token`. Feedback response mail is transactional and independent of the internal notification email rollout switch.

Automatic invitations can reach clients when a prospect is marked Non-Converted, when a configured milestone or 90-day check-in becomes due, or before matter closure. Check contact addresses, automation settings and pending records before deploying.

## Verification

Build both applications and run the real API/browser verification against a disposable replica set:

```powershell
npm.cmd run build
npm.cmd --prefix colin-backend run verify:client-experience
```

The test suite uses synthetic records, a disposable database and an intercepted email provider. It verifies the intended recipients without sending email. Screenshots are saved in the operating system temporary directory.
