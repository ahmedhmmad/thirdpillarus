import { useQuery } from '@tanstack/react-query';
import type { EmailTemplate } from '@bms/shared/src/messaging/family-email-texts';
import { api } from '../../api/client';
import { messageHeaders } from './messages-api';

export const TEMPLATES_PATH = '/api/messaging/email-templates';
/** The emails staff send by hand (a System Admin makes them), each with its text in use. */
export const useEmailTemplates = (countryId: string) =>
  useQuery({ queryKey: ['email-templates'], queryFn: () => api<EmailTemplate[]>(TEMPLATES_PATH, { headers: messageHeaders(countryId) }), retry: false });
