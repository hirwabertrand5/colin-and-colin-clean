export const FEEDBACK_VERSION = 'client-experience-v1';
export const EXPERIENCE_VERSION = 'client-experience-v2';
export const SATISFACTION = ['Very Dissatisfied', 'Dissatisfied', 'Neutral', 'Satisfied', 'Very Satisfied'] as const;
export const LOSS_CATEGORIES = [
  'Pricing & Commercial Issues', 'Response & Service Issues', 'Scope & Service Issues',
  'Client Decision Issues', 'Competitive Issues', 'Internal Firm Constraints',
  'Client Experience Issues', 'Administrative Issues', 'Other',
] as const;
export const MILESTONES = ['Legal Opinion Delivered', 'Major Litigation Milestone', 'Major Transaction Milestone'] as const;
export const answerLabel = (answer: unknown) => answer === true ? 'Yes' : answer === false ? 'No' : answer === 'Maybe' ? 'Maybe' : 'N/A';
export const FEEDBACK_TYPES = [
  { id: 'GENERAL_FEEDBACK', name: 'Client experience', description: 'A short review of the client’s experience with our firm.' },
  { id: 'MID_MATTER_FEEDBACK', name: 'Mid-matter feedback', description: 'Understand how the engagement is progressing.' },
  { id: 'MATTER_COMPLETION_FEEDBACK', name: 'Matter completion', description: 'Reflect on the completed engagement.' },
  { id: 'LOST_PROSPECT_FEEDBACK', name: 'Lost prospect', description: 'Understand why a prospective client did not proceed.' },
] as const;
export const FEEDBACK_QUESTIONS = [
  { key: 'overallRating', label: 'How would you rate your overall experience with our firm?' },
  { key: 'wouldRecommend', label: 'Would you recommend Colin & Colin to someone else?' },
  { key: 'wouldInstructAgain', label: 'Would you choose our firm for another legal matter?' },
  { key: 'comments', label: 'Is there anything we could have done better?' },
] as const;
export const FEEDBACK_REASONS = [
  { category: 'Commercial', options: ['Fees or budget considerations', 'Chose another law firm or advisor'] },
  { category: 'Matter', options: ['Matter no longer requires legal assistance', 'Matter has been postponed or delayed', 'Decided to handle the matter internally'] },
  { category: 'Service Experience', options: ['Response time was too slow', 'Communication was not satisfactory', 'Follow-up was insufficient', 'I was not confident the firm was the right fit for my matter'] },
  { category: 'Other', options: ['Prefer not to say', 'Other'] },
] as const;
export const FEEDBACK_NOTICE = 'Your feedback is shared with our client experience team to improve our service and address any concerns. Your responses are linked to this invitation and are not anonymous.';
