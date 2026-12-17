/** How a household entered the system (households.intake_source). INTAKE_SOURCES in households.ts is only what staff may submit. */
export const HOUSEHOLD_INTAKE_SOURCES = ['staff', 'import', 'invitation', 'public_link'] as const;
export type HouseholdIntakeSource = (typeof HOUSEHOLD_INTAKE_SOURCES)[number];
