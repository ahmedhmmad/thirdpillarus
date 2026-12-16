import type { ExportData } from '@bms/shared';

/** What `report_data` holds, by kind (ExportDataSchema). The templates render exactly this. */
export type DashboardExportData = Extract<ExportData, { kind: 'dashboard' }>;
export type StatementExportData = Extract<ExportData, { kind: 'statement' }>;
