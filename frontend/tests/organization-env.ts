/** A sample organisation for the tests: Malay first, one address rule for students and one for staff. */
export const TEST_ORGANIZATION: Record<string, string> = {
  UNIMAIL_DEFAULT_LANGUAGE: "ms",
  UNIMAIL_TIME_ZONE: "Asia/Kuala_Lumpur",
  UNIMAIL_STUDENT_EMAIL_PATTERN: "^([0-9]{8,12})@student\\.example\\.edu$",
  UNIMAIL_STAFF_EMAIL_DOMAINS: "example.edu",
  UNIMAIL_STAFF_EMAIL_PATTERN: "^[a-z0-9._%+-]+@example\\.edu$",
};
