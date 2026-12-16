/** Shared by the API and browser so deadline authority has one definition. */
export const DEADLINE_AMENDMENT_ROLES = ['managing_director', 'managing_partner', 'executive_assistant'];
export const canAmendMatterDeadlines = (role?: string | null) => DEADLINE_AMENDMENT_ROLES.includes(role || '');
export const EXTENSION_RISK_STATEMENT = "I have reviewed the request and, in my assessment, proceeding with the above extension will not prejudice the client's interests, affect any court or regulatory deadlines, compromise the firm's position, or create any material legal or procedural risk.";
export const DEADLINE_EXTENSION_TYPES = ['DEADLINE_EXTENSION_REQUESTED', 'DEADLINE_EXTENSION_APPROVED', 'DEADLINE_EXTENSION_REJECTED', 'DEADLINE_EXTENSION_APPLIED', 'DEADLINE_EXTENSION_SUPERSEDED'];
