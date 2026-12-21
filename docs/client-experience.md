# Client Experience

The operating workspace is `/client-experience`. Management opens it through **Clients & Business Development → Client Experience**. Other authorized staff have a direct sidebar entry. Matters and prospects contain a Client Experience tab that filters the same records to the selected engagement.

The workspace has Overview, Feedback Links, Responses, and Follow-Up Actions. Its native questionnaires are independent of intake and Google Forms. General, mid-matter, and completion surveys ask for overall experience (1–5), recommendation, future instruction, and optional comments. The lost-prospect questionnaire retains the existing reason categories and comments.

## Receiving email

The initial feedback receiving address is **hirwabertrand10@gmail.com**. It applies only to feedback summaries. Intake settings and all other email routing are unchanged. A coordinator can change this address under **Client Experience → Settings → Feedback receiving email** after confirmation. No automatic switch to the firm address is configured.

## Invitations and responses

- Generate a private invitation, choose its questionnaire and reviewer, and set a validity of 1–30 days. The client email is optional when sharing a copied link.
- Copy the link or compose and send an invitation through the existing configured email provider. Email status is separate from link and review status.
- Only the initial generation and explicit regeneration return the raw link. Regeneration invalidates the previous link and clears its draft; submitted responses remain immutable.
- Public forms require no client account. Drafts save automatically, with revision checks for conflicting tabs. An expired, revoked, replaced, or submitted invitation cannot accept another response.
- Submission stores the response, queues its receiving summary/client receipt, writes the in-app notification, and records activity in one database transaction. The existing email worker retries temporary failures. Staff can inspect delivery status and retry failed notifications.
- Ratings at or below the configured threshold, negative recommendation/future-instruction answers, and lost-prospect service concerns create a follow-up and red flag. Reviews require an owner and deadline for follow-up and a resolution before closing it. Complaints are recorded only when a reviewer explicitly selects that option.
- Upcoming/overdue follow-up notifications are deduplicated by response, deadline, revision, and threshold. Reassigning a follow-up grants its new owner access to the response.

Coordinators can see all feedback. Other staff can access invitations they created, invitations they review, follow-ups assigned to them, and feedback on their assigned matters. Public responses never include staff identities, other matters, saved feedback after final submission, or raw token hashes.

## Configuration and deployment

Deploy the frontend and backend together. Existing `PUBLIC_CLIENT_URL`, `RESEND_API_KEY`, `EMAIL_FROM`, and optional `EMAIL_REPLY_TO` settings apply; no new provider is needed. As with intake, submission transactions require MongoDB replica-set support. Native invitation links use `/feedback/form/:token`. Feedback response mail is transactional and independent of the internal notification email rollout switch.

Marking a prospect Non-Converted now generates a native lost-prospect invitation when a contact email is available. Other questionnaires are generated and sent manually; they do not introduce unsolicited automatic matter-completion emails.

## Verification

Build both applications and run the real API/browser verification against a disposable replica set:

```powershell
npm.cmd run build
npm.cmd --prefix colin-backend run verify:client-experience
```

The test suite uses synthetic records and intercepts the email provider. It never opens the production database. Screenshots are saved in the operating system temporary directory. To explicitly send a separate delivery smoke test only to the requested receiving address, run:

```powershell
node colin-backend/dist/scripts/verifyClientFeedback.js --send-test-email
```

That optional step reads only the email settings from the backend environment file for the smoke test. Provider acceptance confirms a send attempt; it does not verify placement in the recipient’s inbox.
