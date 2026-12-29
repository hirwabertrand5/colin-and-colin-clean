# Client Experience testing guide

Use a staging database with synthetic prospects and matters. Run the API with its reminder scheduler and a MongoDB replica set. Use a coordinator, a responsible associate, a responsible partner and a different managing partner. All accounts must be active. Use separate browser profiles so you can check permissions.

## 1. Check delivery settings

1. Sign in as an Executive Assistant or Senior Executive Assistant. Open **Client Experience**.
2. Use an isolated staging email provider that captures all outbound mail. Check that **Settings → Feedback receiving email** shows the firm inbox or your authorized staging inbox.
3. Check the link validity, 90-day option and reminders. Confirm that the invitation preview shows the intended client email.
4. Use the built-in **Refresh** button after a background action. The server checks closures and milestones every minute. The age check runs at startup and about every 15 minutes.

Check the captured messages. Invitations and receipts should go to the client on the invitation. Only the firm inbox should receive the summary with the answers. Partner notifications still appear inside the app. A copied link is usable by anyone who has it, so keep test links private. For manual testing without an email provider, use **Generate Feedback Link** and **Copy link**. If the link was generated automatically or the page was refreshed, use **Regenerate**. This replaces the old link and clears its draft.

## 2. Lost prospect questionnaire

1. In **Intake & Prospects**, create a sample prospect with a named partner and associate, a contact email, and an estimated fee.
2. Mark the prospect **Non-Converted**, choose an outcome and save. Check **Client Experience → Feedback Links** for one invitation. Under **Matters → Closed Matters**, search by the prospect number. The row should show **Non-Converted** and **Pending assessment**. Select **Assessment** to open the matching record in Client Experience.
3. Open the invitation in a private window. Check for one dropdown containing 11 reasons under four headings. Choose **Fees or budget considerations**, and enter an optional comment. Verify that the form has no notice checkbox.
4. Wait for **Progress saved**, reload to check the draft, and submit. Reopen the same link. It should show the confirmation without allowing a second submission.
5. Check **Responses** for the client reason. No internal assessment, staff names or approval controls should appear on the public form.

## 3. Confidential assessment and partner approval

1. Open **Internal Assessments** and select the prospect. Check that the client reason appears next to the internal review.
2. As the assigned associate or executive administrator, choose **Pricing & Commercial Issues**, select **Yes**, enter **65** and describe a suggested improvement. Submit for approval. Values below 0 and above 100 should be rejected.
3. Confirm an unassigned associate cannot see the assessment and a coordinator cannot approve it.
4. As the responsible partner, return it for correction with a note. Amend it as the associate, resubmit, then approve as the partner.
5. Check **Approved** in the assessment filter. Search Closed Matters by the original prospect number again. There should be exactly one row, now showing a case number and **Completed**. Open it to check the closed matter. Repeat with a new prospect without email or a reply. Internal assessment and approval should still work.

## 4. Mid-matter feedback

1. For a quick form check, generate a **Mid-matter feedback** link for an active sample matter. The form should have **How are we doing so far?**, five satisfaction choices and optional comments. Choose **Satisfied**. No Red Flag should appear.
2. For automatic triggers, open **Settings**, select the workflow template, select **Key Action** or **Stage**, select the completed work and the milestone. Click **Add milestone**, then **Save settings**.
3. Complete that action or the entire stage after saving the rule. Leave a later action open. Check Feedback Links for the matching trigger. Refresh again and confirm there is only one invitation.
4. Repeat on separate matters for **Legal Opinion Delivered**, **Major Litigation Milestone** and **Major Transaction Milestone**. Existing completions are ignored. The seven-day interval avoids repeated check-ins for closely spaced milestones.
5. For the 90-day check, use an active test matter with a workflow start date at least 90 days ago and no recent mid-matter invitation. Enable the 90-day option. After the next age check, expect one invitation. A second scan must not duplicate it. The automated verification below also tests this without waiting 90 days.

## 5. Matter completion

1. Finish the last Key Action, including sign-off, on a new test matter. Look for **Before matter closure** under Feedback Links. Closure should complete after a successful send without waiting for the reply.
2. Open the link. Check overall satisfaction, **Would you instruct us again?**, **Would you recommend us?**, and optional comments. Submit **Satisfied**, **Maybe**, **Yes**. Check that the response and PDF preserve **Maybe**.
3. Repeat with a missing email or failed delivery. The matter should remain pending. Regenerate the invitation, copy it, share it with the tester and use **Confirm manual delivery** as a coordinator. For a failed email, you can instead resend the regenerated link. Verify closure after the next scan.

## 6. Red Flags and follow-up

1. Use separate invitations to test **Dissatisfied**, **Very Dissatisfied**, and a positive completion rating with **No** for recommendation. Each submission should create one Red Flag and one linked Independent Task. Very Dissatisfied is Critical. The other two are High.
2. Check both partners' in-app notifications. Open the task, choose **Review Red Flag**, and verify the due time is exactly 24 hours after submission. A single response meeting multiple conditions still creates one task.
3. Set the action to **In progress** and save. Check the task status. Try resolving without a resolution. Enter the actual action taken, then resolve. Check that the task is Completed and the flag is Resolved.
4. Try a positive rating with **No** only for instructing again, or a lost prospect who reports poor service. Expect an ordinary follow-up. Check the automated test for overdue escalation without waiting a day.

## 7. Analytics

1. Open **Client Experience → Analytics** or the **Client Experience** shortcut in **Firm Reports**.
2. Filter by date, partner, associate, matter type and questionnaire. Compare with the underlying responses and approved losses. A matter type filter excludes prospects that never became active matters.
3. Check the satisfaction trend, Yes rates, Red Flag completion time, avoidable losses, estimated fees and external versus internal reasons. Download both PDF and Excel. Dates use Kigali time. Yes rates include Maybe in the denominator. Lost fees are estimates from approved losses.
4. Confirm that the Managing Partner dashboard shows shortcuts when action is pending.

## Automated verification

Run these commands from the repository root on a development machine with the project dependencies, MongoDB Memory Server binary and Microsoft Edge installed.

```powershell
npm.cmd run build
npm.cmd --prefix colin-backend run build
Set-Location colin-backend
node dist/scripts/verifyClientFeedback.js --ui
```

The verification uses an isolated, disposable replica set and intercepts email delivery. It checks the client and firm recipients, suppression of pending test mail and submission without a notice. It cannot verify inbox delivery.

## Rules to confirm with management

- The executive administrator uses the existing Executive Assistant or Senior Executive Assistant account. The responsible associate or partner can also complete the assessment. Only the responsible partner can approve. If that account is unavailable or has no partner role, a Managing Partner can approve.
- Red Flags go to the responsible partner and managing partners. When the prospect assignment is unavailable, the system looks for a matching partner in the matter's partner-in-charge, reviewer and signer fields, in that order. The fallback owner is a managing partner, then the invitation reviewer.
- A recent completion invitation can count toward closure to avoid sending a duplicate. The window is 14 days. A sent or manually delivered link must still be valid, or the client must have submitted it.
- Test delivery counts toward closure in the test environment. Keep these checks on sample records.

## Live rollout

Review client contact addresses, milestone mappings, outstanding invitations and matters awaiting closure. Deploy the backend first, then the frontend. The default summary inbox is **info@colinandcolin.com**. The service automatically updates the previously saved test address and preserves custom inboxes. The old test banner and redirect are gone. Earlier invitations are not automatically resent. Verify the thank-you page shows no reference code, including after refresh.
