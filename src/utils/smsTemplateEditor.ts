import {
  STANDARD_APPOINTMENT_TEMPLATE_CONTENT,
  STANDARD_VACCINATION_TEMPLATE_CONTENT,
} from '../../shared/utils/smsTemplate.ts';
import type { SmsTemplate } from '../../shared/types/domain.ts';

export type TemplateCategory = SmsTemplate['category'];
export type TemplateLanguage = SmsTemplate['language'];

export interface CursorTagInsertionResult {
  nextContent: string;
  nextCursorPos: number;
}

export interface StandardTemplateDefaults {
  title: string;
  content: string;
}

const STANDARD_TEMPLATES: Record<
  TemplateCategory,
  Record<TemplateLanguage, StandardTemplateDefaults>
> = {
  VACCINATION: {
    fr: {
      title: 'Rappel Vaccin Standard (FR)',
      content: STANDARD_VACCINATION_TEMPLATE_CONTENT,
    },
    ar: {
      title: 'تذكير بالتلقيح القياسي (AR)',
      content:
        'عيادة My Vet: مرحبا {{ownerName}}، موعد تلقيح {{animalName}} ({{vaccineName}}) مقرر يوم {{dueDate}}. أولاد فايت. الهاتف: 0797638704',
    },
  },
  APPOINTMENT: {
    fr: {
      title: 'Confirmation Rendez-vous 24h (FR)',
      content: STANDARD_APPOINTMENT_TEMPLATE_CONTENT,
    },
    ar: {
      title: 'تذكير بالموعد القياسي (AR)',
      content:
        'عيادة My Vet: مرحبا {{ownerName}}، تذكير بموعد {{animalName}} يوم {{date}} الساعة {{time}}. تعاونية المستقبل، أولاد فايت. الهاتف: 0797638704',
    },
  },
  POST_OP: {
    fr: {
      title: 'Suivi Post-Opératoire (FR)',
      content:
        'Cabinet My Vet: Bonjour {{ownerName}}, comment se porte {{animalName}} suite à son intervention ? En cas de besoin appelez le 0797 63 87 04.',
    },
    ar: {
      title: 'متابعة ما بعد الجراحة (AR)',
      content:
        'عيادة My Vet: مرحبا {{ownerName}}، كيف حال {{animalName}} بعد العملية؟ لأي استفسار يرجى الاتصال على 0797638704.',
    },
  },
  URGENCE: {
    fr: {
      title: 'Alerte Urgence (FR)',
      content:
        'Cabinet My Vet (Urgence): Bonjour {{ownerName}}, veuillez nous contacter rapidement concernant {{animalName}} au 0797 63 87 04.',
    },
    ar: {
      title: 'تنبيه طارئ (AR)',
      content:
        'عيادة My Vet (طوارئ): مرحبا {{ownerName}}، يرجى الاتصال بنا فوراً بخصوص {{animalName}} على الرقم 0797638704.',
    },
  },
};

export function insertTagAtCursor(
  content: string,
  tag: string,
  selectionStart?: number | null,
  selectionEnd?: number | null
): CursorTagInsertionResult {
  const len = content.length;
  const rawStart =
    typeof selectionStart === 'number' && !Number.isNaN(selectionStart)
      ? selectionStart
      : len;
  const rawEnd =
    typeof selectionEnd === 'number' && !Number.isNaN(selectionEnd)
      ? selectionEnd
      : rawStart;

  const clampedStart = Math.max(0, Math.min(len, rawStart));
  const clampedEnd = Math.max(0, Math.min(len, rawEnd));
  const start = Math.min(clampedStart, clampedEnd);
  const end = Math.max(clampedStart, clampedEnd);

  const before = content.slice(0, start);
  const after = content.slice(end);

  const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
  const needsTrailingSpace =
    after.length > 0 && !/^[\s.,!?;:)\]}،؛؟]/.test(after);

  const prefixSpace = needsLeadingSpace ? ' ' : '';
  const suffixSpace = needsTrailingSpace ? ' ' : '';
  const nextContent = `${before}${prefixSpace}${tag}${suffixSpace}${after}`;
  const nextCursorPos = before.length + prefixSpace.length + tag.length;

  return {
    nextContent,
    nextCursorPos,
  };
}

export function getStandardTemplateDefaults(
  category: TemplateCategory,
  language: TemplateLanguage
): StandardTemplateDefaults {
  const byCategory = STANDARD_TEMPLATES[category] || STANDARD_TEMPLATES.VACCINATION;
  return byCategory[language] || byCategory.fr;
}

export function isMatchingStandardTemplate(
  content: string,
  category: TemplateCategory,
  language: TemplateLanguage
): boolean {
  const standard = getStandardTemplateDefaults(category, language);
  return content.trim() === standard.content.trim();
}

export function hasCustomTemplateEdits(params: {
  title: string;
  content: string;
  category: TemplateCategory;
  language: TemplateLanguage;
  baseline?: {
    title: string;
    content: string;
    category: TemplateCategory;
    language: TemplateLanguage;
  } | null;
  newTemplateInitialContent?: string;
}): boolean {
  const standard = getStandardTemplateDefaults(params.category, params.language);
  const trimmedContent = params.content.trim();
  const trimmedTitle = params.title.trim();

  // Already identical to the target standard template -> nothing custom to discard
  if (
    trimmedContent === standard.content.trim() &&
    trimmedTitle === standard.title.trim()
  ) {
    return false;
  }

  if (params.baseline) {
    if (
      trimmedContent !== params.baseline.content.trim() ||
      trimmedTitle !== params.baseline.title.trim()
    ) {
      return true;
    }
    return trimmedContent !== standard.content.trim();
  }

  // New unsaved template draft
  if (
    params.newTemplateInitialContent !== undefined &&
    trimmedContent === params.newTemplateInitialContent.trim()
  ) {
    return false;
  }

  return trimmedContent !== standard.content.trim();
}
