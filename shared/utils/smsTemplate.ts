import type { SmsReminder, SmsTemplate } from '../types/domain.ts';

export const STANDARD_VACCINATION_TEMPLATE_CONTENT =
  'Cabinet My Vet: Bonjour {{ownerName}}, le rappel vaccin ({{vaccineName}}) pour {{animalName}} est prévu le {{dueDate}}. Tel: 0797 63 87 04 (Ouled Fayet).';

export const STANDARD_APPOINTMENT_TEMPLATE_CONTENT =
  'Cabinet My Vet: Rappel de votre RDV pour {{animalName}} le {{date}} à {{time}}. Coopérative El Moustakbel, Ouled Fayet. Tel: 0797 63 87 04.';

export type SmsTemplateVariables = Record<string, string | number | undefined | null>;

function pickFirstValue(
  normalizedMap: Map<string, string>,
  keys: string[],
  fallback = ''
): string {
  for (const key of keys) {
    const found = normalizedMap.get(key.toLowerCase());
    if (found !== undefined && found !== '') return found;
  }
  return fallback;
}

/**
 * Renders both `{{var}}` and `{var}` placeholders across English and French variable names
 * (ownerName/proprietaire, animalName/animal, vaccineName/vaccin, dueDate/date, time/heure, etc.).
 */
export function renderSmsTemplate(
  templateContent: string,
  variables: SmsTemplateVariables
): string {
  const rawMap = new Map<string, string>();
  for (const [k, v] of Object.entries(variables)) {
    if (v !== undefined && v !== null) {
      rawMap.set(k.toLowerCase(), String(v));
    }
  }

  const resolvedMap = new Map<string, string>(rawMap);
  const ownerVal = pickFirstValue(rawMap, ['ownername', 'proprietaire', 'owner', 'client']);
  const animalVal = pickFirstValue(rawMap, ['animalname', 'animal', 'patient']);
  const vaccineVal = pickFirstValue(rawMap, ['vaccinename', 'vaccin', 'vaccine']);
  const dueDateVal = pickFirstValue(rawMap, ['duedate', 'date']);
  const dateVal = pickFirstValue(rawMap, ['date', 'duedate']);
  const timeVal = pickFirstValue(rawMap, ['time', 'heure']);
  const clinicVal = pickFirstValue(rawMap, ['clinicname', 'cabinet'], 'Cabinet My Vet');
  const phoneVal = pickFirstValue(
    rawMap,
    ['clinicphone', 'telephone_cabinet', 'phone_cabinet'],
    '0797 63 87 04'
  );

  for (const key of ['ownername', 'proprietaire', 'owner', 'client']) {
    if (ownerVal || !resolvedMap.has(key)) resolvedMap.set(key, ownerVal);
  }
  for (const key of ['animalname', 'animal', 'patient']) {
    if (animalVal || !resolvedMap.has(key)) resolvedMap.set(key, animalVal);
  }
  for (const key of ['vaccinename', 'vaccin', 'vaccine']) {
    if (vaccineVal || !resolvedMap.has(key)) resolvedMap.set(key, vaccineVal);
  }
  if (dueDateVal || !resolvedMap.has('duedate')) resolvedMap.set('duedate', dueDateVal);
  if (dateVal || !resolvedMap.has('date')) resolvedMap.set('date', dateVal);
  for (const key of ['time', 'heure']) {
    if (timeVal || !resolvedMap.has(key)) resolvedMap.set(key, timeVal);
  }
  for (const key of ['clinicname', 'cabinet']) {
    resolvedMap.set(key, clinicVal);
  }
  for (const key of ['clinicphone', 'telephone_cabinet', 'phone_cabinet']) {
    resolvedMap.set(key, phoneVal);
  }

  return templateContent
    .replace(/\{\{(\w+)\}\}/g, (_, key: string) => resolvedMap.get(key.toLowerCase()) ?? '')
    .replace(/\{(\w+)\}/g, (_, key: string) => resolvedMap.get(key.toLowerCase()) ?? '');
}

export function getTemplateCategoryForReminder(
  reminderType: string
): SmsTemplate['category'] {
  const upper = (reminderType || '').toUpperCase();
  if (upper.startsWith('VACCINATION')) return 'VACCINATION';
  if (upper.startsWith('POST_OP')) return 'POST_OP';
  if (upper.startsWith('URGENCE')) return 'URGENCE';
  return 'APPOINTMENT';
}

export function selectTemplateForReminder(
  reminderType: string,
  templates: SmsTemplate[],
  preferredLanguage: 'fr' | 'ar' = 'fr'
): SmsTemplate | undefined {
  const category = getTemplateCategoryForReminder(reminderType);
  return (
    templates.find((t) => t.category === category && t.language === preferredLanguage && t.is_default) ||
    templates.find((t) => t.category === category && t.language === preferredLanguage) ||
    templates.find((t) => t.category === category && t.is_default) ||
    templates.find((t) => t.category === category)
  );
}

export function renderReminderMessage(
  reminder: Partial<SmsReminder> & { reminder_type: string },
  templates: SmsTemplate[],
  clinic?: { name?: string | null; phone?: string | null } | null
): string {
  const category = getTemplateCategoryForReminder(reminder.reminder_type);
  const lang = reminder.preferred_language || 'fr';
  const tpl = selectTemplateForReminder(reminder.reminder_type, templates, lang);

  const fallbackTemplate =
    category === 'VACCINATION'
      ? STANDARD_VACCINATION_TEMPLATE_CONTENT
      : STANDARD_APPOINTMENT_TEMPLATE_CONTENT;

  const fallbackDate = reminder.scheduled_at ? reminder.scheduled_at.slice(0, 10) : '';
  const dueDate = reminder.due_date || reminder.appointment_date || fallbackDate;
  const date = reminder.appointment_date || reminder.due_date || fallbackDate;

  return renderSmsTemplate(tpl?.content || fallbackTemplate, {
    ownerName: reminder.owner_name || 'Client',
    animalName: reminder.animal_name || 'votre compagnon',
    vaccineName: reminder.vaccine_name || 'Vaccin annuel',
    dueDate,
    date,
    time: reminder.appointment_time || '',
    clinicName: clinic?.name || 'Cabinet My Vet',
    clinicPhone: clinic?.phone || '0797 63 87 04',
  });
}
