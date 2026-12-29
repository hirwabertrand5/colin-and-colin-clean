export const FEEDBACK_INBOX = 'info@colinandcolin.com';

// Only used to retire settings and queued deliveries from the test rollout.
export const wasFeedbackTestInbox = (address?: string) =>
  address?.trim().toLowerCase() === 'hirwabertrand10@gmail.com';
