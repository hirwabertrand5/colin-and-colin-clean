// Sending to clients is an explicit deployment decision, independent of intake.
export const feedbackTestInbox = 'hirwabertrand10@gmail.com';
export const feedbackTestMode = () => process.env.CLIENT_EXPERIENCE_LIVE !== 'true';
export const feedbackRecipient = (address: string) => feedbackTestMode() ? feedbackTestInbox : address;
