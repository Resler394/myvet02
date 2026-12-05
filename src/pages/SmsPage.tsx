import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  MessageSquare,
  Clock,
  History,
  FileText,
  Settings,
  Send,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Plus,
  ShieldCheck,
  Smartphone,
  Calendar,
  X,
  Sparkles,
  Info,
  CheckCheck,
  XCircle,
  RotateCcw,
  Syringe,
} from 'lucide-react';
import { calculateClientSmsSegments } from '../utils/smsCalc';
import { formatAlgerianPhone } from '../utils/phoneUtils';
import { Modal } from '../components/common/Modal';
import { api, ApiError } from '../services/apiClient';
import { useClinicData } from '../context/DataContext';
import { useLanguage } from '../context/LanguageContext';
import { formatLocalizedDate } from '../i18n';
import {
  getDateKeyInTimeZone,
  getReminderDueDateKey,
  getReminderScheduledDateKey,
  groupRemindersByDueDate,
  pickRelevantVaccination,
  reminderMatchesDateFilter,
} from '../utils/reminderGrouping';
import {
  getStandardTemplateDefaults,
  hasCustomTemplateEdits,
  insertTagAtCursor,
  isMatchingStandardTemplate,
} from '../utils/smsTemplateEditor';
import {
  buildBulkReviewItems,
  normalizeBulkDispatchSummary,
  selectBulkTargets,
  type BulkDispatchApiResponse,
  type BulkDispatchSummary,
} from '../utils/bulkReminderSummary';
import {
  renderReminderMessage,
  renderSmsTemplate,
  STANDARD_VACCINATION_TEMPLATE_CONTENT,
} from '../../shared/utils/smsTemplate';
import type { SmsConfig, SmsLog, SmsReminder, SmsTemplate } from '../types';

type TabType = 'overview' | 'scheduled' | 'history' | 'templates' | 'settings';

function safeParseJson(raw?: string | null): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

export const SmsPage: React.FC = () => {
  const { clients, patients, vaccinations } = useClinicData();
  const { language, locale, t } = useLanguage();
  const [activeTab, setActiveTab] = useState<TabType>('overview');
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Configuration
  const [config, setConfig] = useState<SmsConfig>({
    id: 'default',
    provider_mode: 'TEST',
    active_provider: 'Ooredoo_Business_Algeria',
    api_key_configured: false,
    enable_vaccination_reminders: true,
    vaccination_intervals: '7,3,1',
    enable_appointment_reminders: true,
    appointment_interval_hours: 24,
    sending_start_hour: 8,
    sending_end_hour: 20,
    timezone: 'Africa/Algiers',
  });

  // Scheduled Queue
  const [reminders, setReminders] = useState<SmsReminder[]>([]);
  const [reminderFilter, setReminderFilter] = useState<'ALL' | 'Scheduled' | 'Sent' | 'Failed'>('ALL');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [selectedReminderIds, setSelectedReminderIds] = useState<string[]>([]);
  const [isBulkSending, setIsBulkSending] = useState(false);
  const [isBulkReviewOpen, setIsBulkReviewOpen] = useState(false);
  const [bulkReviewTargets, setBulkReviewTargets] = useState<SmsReminder[]>([]);
  const [bulkDispatchSummary, setBulkDispatchSummary] = useState<BulkDispatchSummary | null>(null);

  // Real Logs from Backend
  const [logs, setLogs] = useState<SmsLog[]>([]);
  const [logSearch, setLogSearch] = useState('');
  const [logStatusFilter, setLogStatusFilter] = useState<'ALL' | 'Delivered' | 'Sent' | 'Failed'>('ALL');
  const [selectedLogPayload, setSelectedLogPayload] = useState<SmsLog | null>(null);

  // Templates
  const [templates, setTemplates] = useState<SmsTemplate[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<SmsTemplate | null>(null);
  const [templateContent, setTemplateContent] = useState('');
  const [templateTitle, setTemplateTitle] = useState('');
  const [templateCategory, setTemplateCategory] = useState<'VACCINATION' | 'APPOINTMENT' | 'POST_OP' | 'URGENCE'>('VACCINATION');
  const [templateLanguage, setTemplateLanguage] = useState<'fr' | 'ar'>('fr');
  const [previewPatientId, setPreviewPatientId] = useState<string>('__AUTO__');
  const [isResetConfirmOpen, setIsResetConfirmOpen] = useState(false);
  const templateTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaInteractedRef = useRef(false);

  // Manual Compose Modal (auto-populates from selected owner + animal)
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [manualOwnerId, setManualOwnerId] = useState('');
  const [manualAnimalId, setManualAnimalId] = useState('');
  const [manualRecipient, setManualRecipient] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualAnimal, setManualAnimal] = useState('');
  const [manualMessage, setManualMessage] = useState('');
  const [isSendingManual, setIsSendingManual] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const [cfgData, queueData, logsData, tplData] = await Promise.all([
        api.get<SmsConfig>('/api/sms/config'),
        api.get<SmsReminder[]>('/api/sms/reminders'),
        api.get<SmsLog[]>('/api/sms/history'),
        api.get<SmsTemplate[]>('/api/sms/templates'),
      ]);

      if (cfgData && cfgData.active_provider) {
        setConfig(cfgData);
      }
      if (Array.isArray(queueData)) {
        setReminders(queueData);
      }
      if (Array.isArray(logsData)) {
        setLogs(logsData);
      }
      if (Array.isArray(tplData) && tplData.length > 0) {
        setTemplates(tplData);
        setSelectedTemplate((prev) => {
          if (prev) {
            const match = tplData.find((item) => item.id === prev.id);
            if (match) {
              setTemplateTitle(match.title);
              setTemplateContent(match.content);
              setTemplateCategory(match.category);
              setTemplateLanguage(match.language || 'fr');
              return match;
            }
          }
          const defaultTpl =
            tplData.find((item) => item.is_default && item.category === 'VACCINATION') ||
            tplData.find((item) => item.is_default) ||
            tplData[0];
          setTemplateTitle(defaultTpl.title);
          setTemplateContent(defaultTpl.content);
          setTemplateCategory(defaultTpl.category);
          setTemplateLanguage(defaultTpl.language || 'fr');
          return defaultTpl;
        });
      }
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.loadError);
    } finally {
      setLoading(false);
    }
  }, [t.sms.loadError]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Trigger Cron reminder processor
  const handleTriggerScheduler = async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const data = await api.post<{ results?: { sent?: number; claimed?: number; deferred?: number; failed?: number } }>(
        '/api/cron/process-reminders',
        { bypassWindow: true }
      );
      setStatusMessage(
        `${t.sms.schedulerResultPrefix} ${data.results?.sent || 0} ${t.sms.schedulerSentWord}, ${data.results?.deferred || 0} ${t.sms.schedulerDeferredWord}, ${data.results?.failed || 0} ${t.sms.schedulerFailedWord}.`
      );
      await fetchData();
      setTimeout(() => setStatusMessage(null), 5000);
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.schedulerError);
    } finally {
      setLoading(false);
    }
  };

  // Real instant dispatch of a scheduled reminder
  const handleSendReminderNow = async (reminder: SmsReminder) => {
    setErrorMessage(null);
    try {
      const res = await api.post<{ success?: boolean; isSimulated?: boolean; error?: string | null }>(
        `/api/sms/send-now/${encodeURIComponent(reminder.id)}`
      );
      if (res.success === false) {
        setErrorMessage(res.error || t.sms.reminderSendError);
      } else {
        setStatusMessage(
          res.isSimulated
            ? `${t.sms.reminderSentSimPrefix} ${reminder.owner_name} ${t.sms.reminderSentSimSuffix}`
            : `${t.sms.reminderSentProdPrefix} ${reminder.owner_name}.`
        );
      }
      await fetchData();
      setTimeout(() => setStatusMessage(null), 4000);
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.reminderSendError);
    }
  };

  // Open pre-send review modal before bulk dispatch
  const handleOpenBulkReviewModal = () => {
    const bulkTargets = selectBulkTargets(
      reminders,
      selectedReminderIds,
      selectedDate,
      config.timezone
    );

    if (bulkTargets.length === 0) {
      setErrorMessage(t.sms.bulkNothingToSend);
      return;
    }

    setErrorMessage(null);
    setBulkReviewTargets(bulkTargets);
    setIsBulkReviewOpen(true);
  };

  // Confirm and execute bulk dispatch from review modal
  const handleConfirmBulkSend = async () => {
    if (bulkReviewTargets.length === 0) {
      setIsBulkReviewOpen(false);
      setErrorMessage(t.sms.bulkNothingToSend);
      return;
    }

    setIsBulkSending(true);
    setErrorMessage(null);
    try {
      const payload = { reminderIds: bulkReviewTargets.map((r) => r.id) };

      const res = await api.post<BulkDispatchApiResponse>('/api/sms/send-bulk', payload);
      const summary = normalizeBulkDispatchSummary(res, bulkReviewTargets.length);

      setBulkDispatchSummary(summary);
      setIsBulkReviewOpen(false);
      setBulkReviewTargets([]);
      setSelectedReminderIds([]);

      if (summary.sent === 0 && summary.simulated === 0 && summary.failed > 0) {
        setErrorMessage(res.results?.find((r) => r.reason)?.reason || t.sms.reminderSendError);
      } else if (summary.sent === 0 && summary.simulated === 0 && summary.skipped === 0) {
        setErrorMessage(t.sms.bulkNothingToSend);
      } else if (summary.isSimulatedMode) {
        setStatusMessage(
          `${summary.simulated} ${t.sms.bulkSentSimResult}${
            summary.failed > 0 ? ` · ${summary.failed} ${t.sms.bulkFailedSuffix}` : ''
          }.`
        );
      } else {
        setStatusMessage(
          `${summary.sent} ${t.sms.bulkSentRealResult}${
            summary.failed > 0 ? ` · ${summary.failed} ${t.sms.bulkFailedSuffix}` : ''
          }.`
        );
      }

      await fetchData();
      setTimeout(() => setStatusMessage(null), 5000);
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.reminderSendError);
    } finally {
      setIsBulkSending(false);
    }
  };

  // Real cancellation of a scheduled reminder
  const handleCancelReminder = async (id: string) => {
    setErrorMessage(null);
    try {
      await api.post(`/api/sms/cancel/${encodeURIComponent(id)}`);
      setStatusMessage(t.sms.reminderCancelledNotice);
      await fetchData();
      setTimeout(() => setStatusMessage(null), 3000);
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.reminderCancelError);
    }
  };

  // Retry failed reminder
  const handleRetryReminder = async (id: string) => {
    setErrorMessage(null);
    try {
      await api.post(`/api/sms/retry/${encodeURIComponent(id)}`);
      setStatusMessage(t.sms.reminderRetriedNotice);
      await fetchData();
      setTimeout(() => setStatusMessage(null), 3000);
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.reminderRetryError);
    }
  };

  const buildStandardMessageForSelection = (
    ownerName: string,
    animalName: string,
    animalId?: string,
    preferredLang: 'fr' | 'ar' = 'fr'
  ) => {
    const vac = animalId ? vaccinations.find((v) => v.animalId === animalId) : undefined;
    const tpl =
      templates.find((item) => item.category === 'VACCINATION' && item.language === preferredLang && item.is_default) ||
      templates.find((item) => item.category === 'VACCINATION' && item.language === preferredLang) ||
      templates.find((item) => item.category === 'VACCINATION');
    return renderSmsTemplate(tpl?.content || STANDARD_VACCINATION_TEMPLATE_CONTENT, {
      ownerName: ownerName || 'Client',
      animalName: animalName || 'votre compagnon',
      vaccineName: vac?.vaccineName || 'Vaccin annuel',
      dueDate: vac?.nextDueDate || getDateKeyInTimeZone(new Date().toISOString(), config.timezone),
    });
  };

  const openManualComposeModal = () => {
    setErrorMessage(null);
    setManualOwnerId('');
    setManualAnimalId('');
    setManualName('');
    setManualRecipient('');
    setManualAnimal('');
    setManualMessage('');
    setIsManualModalOpen(true);
  };

  const handleSelectManualOwner = (ownerId: string) => {
    setManualOwnerId(ownerId);
    const owner = clients.find((c) => c.id === ownerId);
    if (!owner) {
      setManualAnimalId('');
      return;
    }
    const ownerPets = patients.filter((p) => p.ownerId === owner.id);
    const firstPet = ownerPets[0];
    setManualName(owner.name);
    setManualRecipient(owner.phone);
    setManualAnimalId(firstPet?.id || '');
    setManualAnimal(firstPet?.name || '');
    setManualMessage(
      buildStandardMessageForSelection(
        owner.name,
        firstPet?.name || '',
        firstPet?.id,
        owner.preferredLanguage || 'fr'
      )
    );
  };

  const handleSelectManualAnimal = (animalId: string) => {
    setManualAnimalId(animalId);
    const pet = patients.find((p) => p.id === animalId);
    const owner = clients.find((c) => c.id === manualOwnerId);
    if (pet) {
      setManualAnimal(pet.name);
      setManualMessage(
        buildStandardMessageForSelection(
          manualName || owner?.name || '',
          pet.name,
          pet.id,
          owner?.preferredLanguage || 'fr'
        )
      );
    }
  };

  // Manual SMS send via real POST /api/sms/test
  const handleSendManualSms = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSendingManual(true);
    setErrorMessage(null);
    try {
      const res = await api.post<{ success?: boolean; phone?: { e164?: string }; isSimulated?: boolean }>(
        '/api/sms/test',
        {
          phone: manualRecipient,
          recipientName: manualName,
          animalName: manualAnimal || 'Animal',
          ownerId: manualOwnerId || undefined,
          animalId: manualAnimalId || undefined,
          category: 'MANUAL',
          message: manualMessage,
        }
      );
      if (res.success === false) {
        setErrorMessage(t.sms.manualSendError);
        setIsSendingManual(false);
        return;
      }
      setIsManualModalOpen(false);
      setStatusMessage(
        `${t.sms.manualSentPrefix} ${manualName} (${res.phone?.e164 || manualRecipient})${
          res.isSimulated ? ` ${t.sms.manualSentSimSuffix}` : ''
        }`
      );
      await fetchData();
      setTimeout(() => setStatusMessage(null), 4500);
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.manualSendError);
    } finally {
      setIsSendingManual(false);
    }
  };

  // Save template
  const handleSaveTemplate = async () => {
    if (!templateTitle.trim() || !templateContent.trim()) return;
    setErrorMessage(null);
    try {
      const saved = await api.post<SmsTemplate>('/api/sms/templates', {
        id: selectedTemplate?.id,
        category: templateCategory,
        title: templateTitle.trim(),
        content: templateContent.trim(),
        language: templateLanguage,
      });
      if (saved && saved.id) {
        setSelectedTemplate(saved);
      }
      setStatusMessage(t.sms.templateSavedNotice);
      await fetchData();
      setTimeout(() => setStatusMessage(null), 3000);
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.templateSaveError);
    }
  };

  // Save config
  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    try {
      const updated = await api.put<SmsConfig>('/api/sms/config', {
        provider_mode: config.provider_mode,
        active_provider: config.active_provider,
        enable_vaccination_reminders: config.enable_vaccination_reminders,
        vaccination_intervals: config.vaccination_intervals,
        enable_appointment_reminders: config.enable_appointment_reminders,
        appointment_interval_hours: config.appointment_interval_hours,
        sending_start_hour: config.sending_start_hour,
        sending_end_hour: config.sending_end_hour,
        timezone: config.timezone,
      });
      setConfig(updated);
      setStatusMessage(t.sms.configSavedNotice);
      setTimeout(() => setStatusMessage(null), 4000);
    } catch (err: any) {
      setErrorMessage(err instanceof ApiError ? err.message : t.sms.configSaveError);
    }
  };

  const handleInsertTag = (tag: string) => {
    const el = templateTextareaRef.current;
    const hasExplicitCursor =
      Boolean(el) &&
      (document.activeElement === el ||
        textareaInteractedRef.current ||
        (typeof el?.selectionStart === 'number' && el.selectionStart > 0) ||
        (typeof el?.selectionEnd === 'number' && el.selectionEnd > 0));

    const start = hasExplicitCursor && el ? el.selectionStart : templateContent.length;
    const end = hasExplicitCursor && el ? el.selectionEnd : start;
    const { nextContent, nextCursorPos } = insertTagAtCursor(
      templateContent,
      tag,
      start,
      end
    );

    textareaInteractedRef.current = true;
    setTemplateContent(nextContent);

    requestAnimationFrame(() => {
      const textarea = templateTextareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(nextCursorPos, nextCursorPos);
    });
  };

  const applyStandardTemplateReset = () => {
    const defaults = getStandardTemplateDefaults(templateCategory, templateLanguage);
    setTemplateTitle(defaults.title);
    setTemplateContent(defaults.content);
    textareaInteractedRef.current = false;
    setIsResetConfirmOpen(false);
    setStatusMessage(t.sms.resetStandardSuccess);
    setTimeout(() => setStatusMessage(null), 3500);
  };

  const handleRequestResetStandard = () => {
    const hasCustom = hasCustomTemplateEdits({
      title: templateTitle,
      content: templateContent,
      category: templateCategory,
      language: templateLanguage,
      baseline: selectedTemplate
        ? {
            title: selectedTemplate.title,
            content: selectedTemplate.content,
            category: selectedTemplate.category,
            language: selectedTemplate.language || 'fr',
          }
        : null,
      newTemplateInitialContent: t.sms.newTemplateDefaultContent,
    });

    if (hasCustom) {
      setIsResetConfirmOpen(true);
    } else {
      applyStandardTemplateReset();
    }
  };

  const templateCalc = calculateClientSmsSegments(templateContent);
  const manualCalc = calculateClientSmsSegments(manualMessage);

  const todayAlgiers = getDateKeyInTimeZone(new Date().toISOString(), config.timezone);

  const effectivePreviewPatientId =
    previewPatientId === '__AUTO__' ? patients[0]?.id || '' : previewPatientId;
  const selectedPreviewPatient = patients.find((p) => p.id === effectivePreviewPatientId);
  const selectedPreviewOwner = selectedPreviewPatient
    ? clients.find((c) => c.id === selectedPreviewPatient.ownerId)
    : undefined;
  const selectedPreviewVaccination = selectedPreviewPatient
    ? pickRelevantVaccination(selectedPreviewPatient.id, vaccinations)
    : undefined;

  const previewOwnerName =
    selectedPreviewOwner?.name ||
    selectedPreviewPatient?.ownerName ||
    (templateLanguage === 'ar' ? 'فاطمة منصوري' : 'Fatima Mansouri');
  const previewAnimalName =
    selectedPreviewPatient?.name || (templateLanguage === 'ar' ? 'نينا' : 'Nina');
  const previewVaccineName =
    selectedPreviewVaccination?.vaccineName ||
    (templateLanguage === 'ar' ? 'التلقيح السنوي' : 'Vaccin annuel');
  const previewDueDate =
    selectedPreviewVaccination?.nextDueDate ||
    selectedPreviewPatient?.nextVisit ||
    todayAlgiers ||
    '2026-08-20';
  const previewClinicName =
    templateLanguage === 'ar' ? 'عيادة My Vet' : 'Cabinet My Vet';

  const renderedTemplatePreview = renderSmsTemplate(templateContent, {
    ownerName: previewOwnerName,
    animalName: previewAnimalName,
    vaccineName: previewVaccineName,
    dueDate: previewDueDate,
    date: previewDueDate,
    time: '09:00',
    clinicName: previewClinicName,
    clinicPhone: '0797 63 87 04',
  });

  const isEditorStandardTemplate =
    Boolean(selectedTemplate?.is_default) ||
    isMatchingStandardTemplate(templateContent, templateCategory, templateLanguage);

  const scheduledDateCounts = new Map<string, number>();
  for (const r of reminders) {
    if (r.status !== 'Scheduled') continue;
    const dk = getReminderScheduledDateKey(r, config.timezone);
    scheduledDateCounts.set(dk, (scheduledDateCounts.get(dk) || 0) + 1);
  }
  const availableScheduledDates = Array.from(scheduledDateCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(0, 6);

  const dueDateGroups = groupRemindersByDueDate(reminders, config.timezone);
  const scheduledDueDateGroups = groupRemindersByDueDate(
    reminders.filter((r) => r.status === 'Scheduled'),
    config.timezone
  );

  const dateFilteredReminders = reminders.filter((r) =>
    reminderMatchesDateFilter(r, selectedDate, config.timezone)
  );

  const filteredReminders = dateFilteredReminders.filter((r) => {
    if (reminderFilter === 'Scheduled') return r.status === 'Scheduled';
    if (reminderFilter === 'Sent') return r.status === 'Sent' || r.status === 'Delivered';
    if (reminderFilter === 'Failed') return r.status === 'Failed';
    return true;
  });

  const bulkEligibleCount = dateFilteredReminders.filter((r) => r.status === 'Scheduled').length;
  const selectedScheduledIds = selectedReminderIds.filter((id) =>
    reminders.some((r) => r.id === id && r.status === 'Scheduled')
  );
  const selectableVisibleReminders = filteredReminders.filter((r) => r.status === 'Scheduled');
  const allVisibleSelected =
    selectableVisibleReminders.length > 0 &&
    selectableVisibleReminders.every((r) => selectedScheduledIds.includes(r.id));

  const toggleReminderSelection = (id: string) => {
    setSelectedReminderIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleToggleSelectAllVisible = () => {
    const visibleIds = selectableVisibleReminders.map((r) => r.id);
    if (visibleIds.length === 0) return;
    if (allVisibleSelected) {
      setSelectedReminderIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedReminderIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const getLogStatusCategory = (status: string): 'Delivered' | 'Sent' | 'Failed' => {
    const s = (status || '').toLowerCase();
    if (s.includes('fail') || s.includes('echec') || s.includes('échec') || s.includes('err') || s.includes('cancel')) {
      return 'Failed';
    }
    if (s.includes('deliver') || s.includes('livr') || s.includes('délivr')) {
      return 'Delivered';
    }
    return 'Sent';
  };

  const countDelivered = logs.filter((l) => getLogStatusCategory(l.status) === 'Delivered').length;
  const countSent = logs.filter((l) => getLogStatusCategory(l.status) === 'Sent').length;
  const countFailed = logs.filter((l) => getLogStatusCategory(l.status) === 'Failed').length;

  const deliverabilityRate =
    logs.length === 0 ? null : Math.round(((countDelivered + countSent) / logs.length) * 100);

  // Real Algerian mobile carrier distribution from registered clinic clients
  const carrierCounts = { Ooredoo: 0, Mobilis: 0, Djezzy: 0 };
  for (const c of clients) {
    const { carrier } = formatAlgerianPhone(c.phone);
    if (carrier === 'Ooredoo') carrierCounts.Ooredoo += 1;
    else if (carrier === 'Mobilis') carrierCounts.Mobilis += 1;
    else if (carrier === 'Djezzy') carrierCounts.Djezzy += 1;
  }
  const carrierTotal = carrierCounts.Ooredoo + carrierCounts.Mobilis + carrierCounts.Djezzy;
  const carrierPct = {
    Ooredoo: carrierTotal ? Math.round((carrierCounts.Ooredoo / carrierTotal) * 100) : 0,
    Mobilis: carrierTotal ? Math.round((carrierCounts.Mobilis / carrierTotal) * 100) : 0,
    Djezzy: carrierTotal ? Math.round((carrierCounts.Djezzy / carrierTotal) * 100) : 0,
  };

  const filteredLogs = logs.filter((l) => {
    const matchesSearch =
      l.recipient_name.toLowerCase().includes(logSearch.toLowerCase()) ||
      l.recipient_phone.includes(logSearch) ||
      l.message_content.toLowerCase().includes(logSearch.toLowerCase());
    if (!matchesSearch) return false;
    if (logStatusFilter === 'ALL') return true;
    return getLogStatusCategory(l.status) === logStatusFilter;
  });

  const translateReminderStatus = (status: string) => {
    if (status === 'Scheduled') return t.sms.reminderStatusScheduled;
    if (status === 'Sent') return t.sms.reminderStatusSent;
    if (status === 'Delivered') return t.sms.reminderStatusDelivered;
    if (status === 'Failed') return t.sms.reminderStatusFailed;
    if (status === 'Cancelled') return t.sms.reminderStatusCancelled;
    return status;
  };

  const renderLogStatusBadge = (status: string, compact = false) => {
    const category = getLogStatusCategory(status);

    if (category === 'Delivered') {
      return (
        <span
          className={`inline-flex items-center gap-1.5 rounded-full font-bold transition-all shadow-2xs ${
            compact ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1 text-xs'
          } bg-[#CAE4C5] text-[#254222] border border-[#99CC66]/60`}
          title={t.sms.badgeDeliveredTitle}
        >
          <CheckCheck className="w-3.5 h-3.5 text-[#254222] shrink-0" />
          <span>{t.sms.badgeDelivered}</span>
          <span className="w-1.5 h-1.5 rounded-full bg-[#254222] shrink-0" />
        </span>
      );
    }

    if (category === 'Failed') {
      return (
        <span
          className={`inline-flex items-center gap-1.5 rounded-full font-bold transition-all shadow-2xs ${
            compact ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1 text-xs'
          } bg-[#FDF2F0] text-[#7A1E1F] border border-[#E8B4B8]`}
          title={t.sms.badgeFailedTitle}
        >
          <XCircle className="w-3.5 h-3.5 text-[#9E2A2B] shrink-0" />
          <span>{t.sms.badgeFailed}</span>
          <span className="w-1.5 h-1.5 rounded-full bg-[#9E2A2B] shrink-0" />
        </span>
      );
    }

    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded-full font-bold transition-all shadow-2xs ${
          compact ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1 text-xs'
        } bg-[#F7FAF4] text-[#254222] border border-[#CAE4C5]`}
        title={t.sms.badgeSentTitle}
      >
        <Send className="w-3.5 h-3.5 text-[#5E7F52] shrink-0" />
        <span>{t.sms.badgeSent}</span>
        <span className="w-1.5 h-1.5 rounded-full bg-[#99CC66] shrink-0" />
      </span>
    );
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-[1580px] w-full mx-auto space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <MessageSquare className="w-7 h-7 text-[#254222]" />
            <h1 className="text-[24px] sm:text-[26px] font-bold text-[#254222] tracking-tight">
              {t.sms.title}
            </h1>
          </div>
          <p className="text-[14px] text-[#4A6644] mt-0.5">
            {t.sms.subtitle}
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <button
            onClick={handleTriggerScheduler}
            disabled={loading}
            className="px-4 py-2.5 rounded-xl border border-[#CAE4C5] bg-white hover:bg-[#F7FAF4] text-[#254222] font-semibold text-[13px] transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50"
            title={t.sms.runSchedulerTitle}
          >
            <RefreshCw className={`w-4 h-4 text-[#254222] ${loading ? 'animate-spin' : ''}`} />
            <span>{t.sms.runSchedulerBtn}</span>
          </button>

          <button
            onClick={openManualComposeModal}
            className="bg-[#254222] hover:bg-[#1B3219] text-white px-4 py-2.5 rounded-xl font-semibold text-[13px] transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span>{t.sms.composeSmsBtn}</span>
          </button>
        </div>
      </div>

      {/* Global Alerts */}
      {errorMessage && (
        <div className="p-3.5 rounded-xl bg-[#FDF2F0] border border-[#E8B4B8] text-[#7A1E1F] text-[13.5px] font-medium flex items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button onClick={() => setErrorMessage(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {statusMessage && (
        <div className="p-3.5 rounded-xl bg-[#CAE4C5]/60 border border-[#99CC66] text-[#254222] text-[13.5px] font-medium flex items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-[#254222] shrink-0" />
            <span>{statusMessage}</span>
          </div>
          <button onClick={() => setStatusMessage(null)} className="text-[#4A6644] hover:text-[#254222] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Mode Badge Banner */}
      <div className="p-4 rounded-2xl bg-white border border-[#CAE4C5] shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[#CAE4C5] text-[#254222] shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-bold text-[14px] text-[#254222]">{t.sms.gatewayModeLabel}</span>
              {config.provider_mode === 'PRODUCTION' ? (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#254222] text-white">
                  {t.sms.badgeProductionActive}
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/50">
                  {t.sms.badgeTestSimulated}
                </span>
              )}
              <span className="text-xs text-[#4A6644]">
                {t.sms.targetOperatorPrefix} <strong className="text-[#254222]">{config.active_provider.replace(/_/g, ' ')}</strong>
              </span>
            </div>
            <p className="text-xs text-[#4A6644] mt-0.5">
              {config.provider_mode === 'PRODUCTION'
                ? config.api_key_configured
                  ? t.sms.productionReadyDesc
                  : t.sms.productionMissingKeysDesc
                : t.sms.testModeDesc}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs text-[#4A6644] shrink-0 bg-[#F7FAF4] px-3 py-2 rounded-xl border border-[#CAE4C5]">
          <Clock className="w-4 h-4 text-[#5E7F52]" />
          <span>
            {t.sms.allowedHoursPrefix}{' '}
            <strong className="text-[#254222]" dir="ltr">
              {config.sending_start_hour}h00 – {config.sending_end_hour}h00
            </strong>{' '}
            {t.sms.algiersTimezoneSuffix}
          </span>
        </div>
      </div>

      {/* Navigation Tabs Bar */}
      <div className="flex items-center gap-2 border-b border-[#CAE4C5] overflow-x-auto pb-1 scrollbar-none">
        <button
          onClick={() => setActiveTab('overview')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-[13.5px] transition-all whitespace-nowrap cursor-pointer ${
            activeTab === 'overview'
              ? 'bg-[#254222] text-white shadow-xs'
              : 'text-[#4A6644] hover:bg-[#CAE4C5]/60 hover:text-[#254222]'
          }`}
        >
          <Sparkles className="w-4 h-4" />
          <span>{t.sms.tabOverview}</span>
        </button>

        <button
          onClick={() => setActiveTab('scheduled')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-[13.5px] transition-all whitespace-nowrap cursor-pointer ${
            activeTab === 'scheduled'
              ? 'bg-[#254222] text-white shadow-xs'
              : 'text-[#4A6644] hover:bg-[#CAE4C5]/60 hover:text-[#254222]'
          }`}
        >
          <Clock className="w-4 h-4" />
          <span>{t.sms.tabScheduled}</span>
          <span className={`px-2 py-0.5 rounded-full text-xs ${activeTab === 'scheduled' ? 'bg-white/20 text-white' : 'bg-[#CAE4C5] text-[#254222]'}`}>
            {reminders.filter((r) => r.status === 'Scheduled').length}
          </span>
        </button>

        <button
          onClick={() => setActiveTab('history')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-[13.5px] transition-all whitespace-nowrap cursor-pointer ${
            activeTab === 'history'
              ? 'bg-[#254222] text-white shadow-xs'
              : 'text-[#4A6644] hover:bg-[#CAE4C5]/60 hover:text-[#254222]'
          }`}
        >
          <History className="w-4 h-4" />
          <span>{t.sms.tabHistory}</span>
          <span className={`px-2 py-0.5 rounded-full text-xs ${activeTab === 'history' ? 'bg-white/20 text-white' : 'bg-[#CAE4C5] text-[#254222]'}`}>
            {logs.length}
          </span>
        </button>

        <button
          onClick={() => setActiveTab('templates')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-[13.5px] transition-all whitespace-nowrap cursor-pointer ${
            activeTab === 'templates'
              ? 'bg-[#254222] text-white shadow-xs'
              : 'text-[#4A6644] hover:bg-[#CAE4C5]/60 hover:text-[#254222]'
          }`}
        >
          <FileText className="w-4 h-4" />
          <span>{t.sms.tabTemplates}</span>
        </button>

        <button
          onClick={() => setActiveTab('settings')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-[13.5px] transition-all whitespace-nowrap cursor-pointer ${
            activeTab === 'settings'
              ? 'bg-[#254222] text-white shadow-xs'
              : 'text-[#4A6644] hover:bg-[#CAE4C5]/60 hover:text-[#254222]'
          }`}
        >
          <Settings className="w-4 h-4" />
          <span>{t.sms.tabSettings}</span>
        </button>
      </div>

      {/* 1. VUE D'ENSEMBLE */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-5 rounded-2xl border border-[#CAE4C5] shadow-2xs">
              <span className="text-[13px] font-medium text-[#4A6644]">{t.sms.kpiProcessedSms}</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-3xl font-extrabold text-[#254222]">{logs.length}</span>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#CAE4C5] text-[#254222]">
                  {t.sms.kpiTotalToDate}
                </span>
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-[#CAE4C5] shadow-2xs">
              <span className="text-[13px] font-medium text-[#4A6644]">{t.sms.kpiPendingReminders}</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-3xl font-extrabold text-[#254222]">
                  {reminders.filter((r) => r.status === 'Scheduled').length}
                </span>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/40">
                  {t.sms.kpiIdempotentQueue}
                </span>
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-[#CAE4C5] shadow-2xs">
              <span className="text-[13px] font-medium text-[#4A6644]">{t.sms.kpiSuccessRate}</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-3xl font-extrabold text-[#254222]">
                  {deliverabilityRate === null ? '—' : `${deliverabilityRate}%`}
                </span>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#CAE4C5] text-[#254222]">
                  {countFailed} {countFailed > 1 ? t.sms.kpiFailurePlural : t.sms.kpiFailureSingular}
                </span>
              </div>
            </div>

            <div className="bg-white p-5 rounded-2xl border border-[#CAE4C5] shadow-2xs">
              <span className="text-[13px] font-medium text-[#4A6644]">{t.sms.kpiActiveGateway}</span>
              <div className="flex items-baseline justify-between mt-2">
                <span className="text-xl font-bold text-[#254222] truncate">
                  {config.provider_mode === 'PRODUCTION' ? t.sms.realApiWord : t.sms.simulatorWord}
                </span>
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#CAE4C5] text-[#254222]">
                  {config.provider_mode === 'PRODUCTION' ? t.sms.productionWord : t.sms.testModeWord}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="bg-white p-6 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-4">
              <h2 className="font-bold text-[16px] text-[#254222] flex items-center gap-2">
                <Smartphone className="w-5 h-5 text-[#254222]" />
                <span>{t.sms.carriersTitle}</span>
              </h2>
              <p className="text-xs text-[#4A6644]">
                {t.sms.carriersSubtitle}
              </p>

              <div className="space-y-3 pt-1">
                <div>
                  <div className="flex justify-between text-xs font-semibold text-[#254222] mb-1">
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#ED1C24]" />
                      Ooredoo (05xx) — {carrierCounts.Ooredoo}
                    </span>
                    <span>{carrierPct.Ooredoo}%</span>
                  </div>
                  <div className="w-full h-2 bg-[#F7FAF4] rounded-full overflow-hidden border border-[#CAE4C5]">
                    <div className="h-full bg-[#ED1C24] rounded-full" style={{ width: `${carrierPct.Ooredoo}%` }} />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs font-semibold text-[#254222] mb-1">
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#008A3B]" />
                      Mobilis (06xx) — {carrierCounts.Mobilis}
                    </span>
                    <span>{carrierPct.Mobilis}%</span>
                  </div>
                  <div className="w-full h-2 bg-[#F7FAF4] rounded-full overflow-hidden border border-[#CAE4C5]">
                    <div className="h-full bg-[#008A3B] rounded-full" style={{ width: `${carrierPct.Mobilis}%` }} />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs font-semibold text-[#254222] mb-1">
                    <span className="flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-[#F58220]" />
                      Djezzy (07xx) — {carrierCounts.Djezzy}
                    </span>
                    <span>{carrierPct.Djezzy}%</span>
                  </div>
                  <div className="w-full h-2 bg-[#F7FAF4] rounded-full overflow-hidden border border-[#CAE4C5]">
                    <div className="h-full bg-[#F58220] rounded-full" style={{ width: `${carrierPct.Djezzy}%` }} />
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-[#CAE4C5] text-[11px] text-[#4A6644] flex items-center gap-1.5">
                <Info className="w-4 h-4 text-[#5E7F52] shrink-0" />
                <span>{t.sms.e164Note}</span>
              </div>
            </div>

            <div className="lg:col-span-2 bg-white p-6 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="font-bold text-[16px] text-[#254222] flex items-center gap-2">
                  <Clock className="w-5 h-5 text-[#254222]" />
                  <span>{t.sms.upcomingRemindersTitle}</span>
                </h2>
                <button
                  onClick={() => setActiveTab('scheduled')}
                  className="text-xs font-bold text-[#5E7F52] hover:underline cursor-pointer"
                >
                  {t.sms.viewAllQueueLink}
                </button>
              </div>

              {scheduledDueDateGroups.length > 0 && (
                <div className="bg-[#F7FAF4] p-3 rounded-xl border border-[#CAE4C5] space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#254222]">
                    <span className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-[#5E7F52]" />
                      <span>{t.sms.dueDateSummaryTitle}</span>
                    </span>
                    <span className="text-[11px] font-semibold text-[#4A6644]">
                      {scheduledDueDateGroups.length} {t.sms.dueDateGroupsCountSuffix}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {scheduledDueDateGroups.slice(0, 6).map((group) => (
                      <button
                        key={group.dueDateKey}
                        type="button"
                        onClick={() => {
                          setSelectedDate(group.dueDateKey);
                          setActiveTab('scheduled');
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#CAE4C5]/60 border border-[#CAE4C5] text-xs flex items-center gap-2 transition-colors cursor-pointer"
                      >
                        <span dir="ltr" className="font-mono font-bold text-[#254222]">
                          {group.dueDateKey}
                        </span>
                        <span className="px-1.5 py-0.5 rounded-full text-[10.5px] font-bold bg-[#ECE2B1] text-[#254222]">
                          {group.scheduledCount} {t.sms.pendingShortSuffix}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="divide-y divide-[#CAE4C5]">
                {reminders.slice(0, 4).map((rem) => {
                  const dueDateStr = rem.due_date || rem.appointment_date;
                  return (
                    <div key={rem.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-sm text-[#254222]">{rem.owner_name}</span>
                          <span className="text-xs text-[#4A6644]">({rem.animal_name})</span>
                          <span className="text-xs px-2 py-0.5 rounded-md bg-[#CAE4C5] text-[#254222] font-medium">
                            {rem.reminder_type}
                          </span>
                          {rem.vaccine_name && (
                            <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-md bg-[#ECE2B1]/80 text-[#254222] font-semibold">
                              <Syringe className="w-3 h-3 text-[#254222] shrink-0" />
                              <span>{rem.vaccine_name}</span>
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#4A6644] flex items-center gap-x-2 gap-y-0.5 flex-wrap">
                          <span>
                            {t.sms.numberPrefix}{' '}
                            <strong className="text-[#254222]" dir="ltr">
                              {rem.owner_phone}
                            </strong>
                          </span>
                          <span>&bull;</span>
                          <span>
                            {t.sms.scheduledPrefix} {formatLocalizedDate(rem.scheduled_at, language)}
                          </span>
                          {dueDateStr && (
                            <>
                              <span>&bull;</span>
                              <span>
                                {t.sms.dueDatePrefix}{' '}
                                <strong dir="ltr" className="text-[#254222] font-mono">
                                  {dueDateStr}
                                </strong>
                              </span>
                            </>
                          )}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                        <span
                          className={`text-xs px-2.5 py-1 rounded-full font-bold ${
                            rem.status === 'Sent' || rem.status === 'Delivered'
                              ? 'bg-[#CAE4C5] text-[#254222]'
                              : rem.status === 'Failed'
                              ? 'bg-[#FDF2F0] text-[#9E2A2B]'
                              : 'bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/40'
                          }`}
                        >
                          {translateReminderStatus(rem.status)}
                        </span>
                        {rem.status === 'Scheduled' && (
                          <button
                            onClick={() => handleSendReminderNow(rem)}
                            className="px-3 py-1 bg-[#254222] hover:bg-[#1B3219] text-white rounded-lg text-xs font-semibold cursor-pointer shadow-2xs"
                          >
                            {t.sms.sendShortBtn}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {reminders.length === 0 && (
                  <p className="py-6 text-center text-xs text-[#4A6644]">
                    {t.sms.emptyQueue}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. RAPPELS PLANIFIÉS */}
      {activeTab === 'scheduled' && (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-3">
            {/* Date filter + Bulk send row */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-[#CAE4C5]/70">
              <div className="flex items-center gap-2 flex-wrap">
                <Calendar className="w-4 h-4 text-[#254222]" />
                <span className="text-xs font-bold text-[#4A6644]">{t.sms.filterByDateLabel}</span>
                <input
                  type="date"
                  dir="ltr"
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="min-h-[38px] px-3 py-1.5 bg-[#F7FAF4] border border-[#CAE4C5] rounded-lg text-[16px] sm:text-xs font-semibold text-[#254222] focus:outline-none focus:border-[#254222]"
                />
                <button
                  type="button"
                  onClick={() => setSelectedDate('')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    selectedDate === ''
                      ? 'bg-[#254222] text-white'
                      : 'bg-[#F7FAF4] text-[#4A6644] hover:bg-[#CAE4C5]/60'
                  }`}
                >
                  {t.sms.allDatesBtn}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDate(todayAlgiers)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    selectedDate === todayAlgiers
                      ? 'bg-[#254222] text-white'
                      : 'bg-[#F7FAF4] text-[#4A6644] hover:bg-[#CAE4C5]/60'
                  }`}
                >
                  {t.sms.todayDateBtn}
                </button>
                {availableScheduledDates.map(([dateKey, count]) => (
                  <button
                    key={dateKey}
                    type="button"
                    dir="ltr"
                    onClick={() => setSelectedDate(selectedDate === dateKey ? '' : dateKey)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      selectedDate === dateKey
                        ? 'bg-[#CAE4C5] text-[#254222] border border-[#254222]'
                        : 'bg-[#ECE2B1]/60 text-[#254222] hover:bg-[#ECE2B1]'
                    }`}
                  >
                    {dateKey} ({count})
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 flex-wrap lg:shrink-0">
                <button
                  type="button"
                  onClick={handleOpenBulkReviewModal}
                  disabled={isBulkSending || (selectedScheduledIds.length === 0 && bulkEligibleCount === 0)}
                  className="bg-[#99CC66] hover:bg-[#88BB55] text-[#254222] px-4 py-2 min-h-[40px] sm:min-h-0 rounded-xl font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {isBulkSending
                      ? t.sms.sendingBulkBtn
                      : selectedScheduledIds.length > 0
                      ? `${t.sms.sendBulkSelectedPrefix} (${selectedScheduledIds.length})`
                      : `${t.sms.sendBulkForDateBtnPrefix} (${bulkEligibleCount})`}
                  </span>
                </button>

                <button
                  onClick={openManualComposeModal}
                  className="bg-[#254222] hover:bg-[#1B3219] text-white px-3.5 py-2 rounded-xl font-semibold text-xs flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t.sms.sendManualSmsBtn}</span>
                </button>
              </div>
            </div>

            {/* Status filter row + Selection indicator */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold text-[#4A6644]">{t.sms.filterByStatusLabel}</span>
                {(['ALL', 'Scheduled', 'Sent', 'Failed'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setReminderFilter(f)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      reminderFilter === f
                        ? 'bg-[#254222] text-white'
                        : 'bg-[#F7FAF4] text-[#4A6644] hover:bg-[#CAE4C5]/60'
                    }`}
                  >
                    {f === 'ALL'
                      ? `${t.sms.filterAllCount} (${dateFilteredReminders.length})`
                      : f === 'Scheduled'
                      ? `${t.sms.filterPendingCount} (${dateFilteredReminders.filter((r) => r.status === 'Scheduled').length})`
                      : f === 'Sent'
                      ? `${t.sms.filterSentCount} (${dateFilteredReminders.filter((r) => r.status === 'Sent' || r.status === 'Delivered').length})`
                      : `${t.sms.filterFailedCount} (${dateFilteredReminders.filter((r) => r.status === 'Failed').length})`}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {selectedScheduledIds.length > 0 && (
                  <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-[#CAE4C5]/70 border border-[#99CC66] text-xs font-bold text-[#254222]">
                    <span>
                      {selectedScheduledIds.length} {t.sms.selectedCountSuffix}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedReminderIds([])}
                      className="text-[#4A6644] hover:text-[#254222] underline font-semibold cursor-pointer"
                    >
                      {t.sms.deselectAllLabel}
                    </button>
                  </div>
                )}

                {selectedDate && (
                  <span className="text-xs font-semibold text-[#254222] bg-[#ECE2B1]/70 px-3 py-1 rounded-lg">
                    {t.sms.dueForDateSummaryPrefix} <strong dir="ltr">{selectedDate}</strong>: {bulkEligibleCount}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Persistent Bulk Dispatch Result Summary */}
          {bulkDispatchSummary && (
            <div
              role="status"
              data-testid="bulk-dispatch-summary"
              className="bg-white p-4 sm:p-5 rounded-2xl border-2 border-[#CAE4C5] shadow-2xs space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 flex-wrap">
                  {bulkDispatchSummary.failed > 0 &&
                  bulkDispatchSummary.sent === 0 &&
                  bulkDispatchSummary.simulated === 0 ? (
                    <AlertTriangle className="w-5 h-5 text-[#9E2A2B] shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-5 h-5 text-[#254222] shrink-0" />
                  )}
                  <h2 className="font-bold text-[15px] text-[#254222]">{t.sms.bulkResultTitle}</h2>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                      bulkDispatchSummary.isSimulatedMode
                        ? 'bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/60'
                        : 'bg-[#254222] text-white'
                    }`}
                  >
                    {bulkDispatchSummary.isSimulatedMode
                      ? t.sms.badgeSimulated
                      : t.sms.badgeRealSent}
                  </span>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-auto">
                  <span className="text-xs font-semibold text-[#4A6644] bg-[#F7FAF4] px-2.5 py-1 rounded-lg border border-[#CAE4C5]">
                    {bulkDispatchSummary.total} {t.sms.bulkResultTotalSuffix} &bull;{' '}
                    <span dir="ltr">
                      {new Date(bulkDispatchSummary.completedAt).toLocaleTimeString(locale, {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setBulkDispatchSummary(null)}
                    aria-label={t.common.close}
                    className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#4A6644] hover:text-[#254222] hover:bg-[#F7FAF4] border border-[#CAE4C5] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-[#CAE4C5]/45 border border-[#99CC66]/50 space-y-0.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#4A6644]">
                    {t.sms.bulkStatSent}
                  </div>
                  <div data-testid="bulk-stat-sent" className="text-2xl font-bold text-[#254222]">
                    {bulkDispatchSummary.sent}
                  </div>
                  <div className="text-[11px] text-[#4A6644]">{t.sms.bulkStatSentHint}</div>
                </div>

                <div className="p-3 rounded-xl bg-[#ECE2B1]/60 border border-[#99CC66]/50 space-y-0.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#4A6644]">
                    {t.sms.bulkStatSimulated}
                  </div>
                  <div data-testid="bulk-stat-simulated" className="text-2xl font-bold text-[#254222]">
                    {bulkDispatchSummary.simulated}
                  </div>
                  <div className="text-[11px] text-[#4A6644]">{t.sms.bulkStatSimulatedHint}</div>
                </div>

                <div className="p-3 rounded-xl bg-[#F7FAF4] border border-[#CAE4C5] space-y-0.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#4A6644]">
                    {t.sms.bulkStatSkipped}
                  </div>
                  <div data-testid="bulk-stat-skipped" className="text-2xl font-bold text-[#254222]">
                    {bulkDispatchSummary.skipped}
                  </div>
                  <div className="text-[11px] text-[#4A6644]">{t.sms.bulkStatSkippedHint}</div>
                </div>

                <div
                  className={`p-3 rounded-xl border space-y-0.5 ${
                    bulkDispatchSummary.failed > 0
                      ? 'bg-[#FDF2F0] border-[#E8B4B8]'
                      : 'bg-[#F7FAF4] border-[#CAE4C5]'
                  }`}
                >
                  <div
                    className={`text-[11px] font-bold uppercase tracking-wider ${
                      bulkDispatchSummary.failed > 0 ? 'text-[#7A1E1F]' : 'text-[#4A6644]'
                    }`}
                  >
                    {t.sms.bulkStatFailed}
                  </div>
                  <div
                    data-testid="bulk-stat-failed"
                    className={`text-2xl font-bold ${
                      bulkDispatchSummary.failed > 0 ? 'text-[#9E2A2B]' : 'text-[#254222]'
                    }`}
                  >
                    {bulkDispatchSummary.failed}
                  </div>
                  <div
                    className={`text-[11px] ${
                      bulkDispatchSummary.failed > 0 ? 'text-[#7A1E1F]' : 'text-[#4A6644]'
                    }`}
                  >
                    {t.sms.bulkStatFailedHint}
                  </div>
                </div>
              </div>

              {bulkDispatchSummary.results.length > 0 && (
                <div className="space-y-1.5">
                  <span className="text-xs font-bold text-[#4A6644]">
                    {t.sms.bulkResultDetailsLabel}
                  </span>
                  <div className="max-h-44 overflow-y-auto divide-y divide-[#CAE4C5]/70 bg-[#F7FAF4] rounded-xl border border-[#CAE4C5]">
                    {bulkDispatchSummary.results.map((item) => {
                      const isSkippedItem = item.status === 'Cancelled';
                      const isFailedItem = item.status === 'Failed';
                      return (
                        <div
                          key={item.reminderId}
                          className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                        >
                          <div className="flex items-center gap-2 flex-wrap min-w-0">
                            <span className="font-bold text-[#254222]">{item.ownerName}</span>
                            <span className="text-[#4A6644]">({item.animalName})</span>
                            {item.phone && (
                              <span dir="ltr" className="font-mono text-[11px] text-[#4A6644]">
                                {item.phone}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0 flex-wrap">
                            {item.reason && (
                              <span className="text-[11px] text-[#7A1E1F]">{item.reason}</span>
                            )}
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                                isFailedItem
                                  ? 'bg-[#FDF2F0] text-[#9E2A2B] border border-[#E8B4B8]'
                                  : isSkippedItem
                                  ? 'bg-white text-[#4A6644] border border-[#CAE4C5]'
                                  : item.isSimulated
                                  ? 'bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/50'
                                  : 'bg-[#CAE4C5] text-[#254222]'
                              }`}
                            >
                              {isFailedItem
                                ? t.sms.bulkStatFailed
                                : isSkippedItem
                                ? t.sms.bulkStatSkipped
                                : item.isSimulated
                                ? t.sms.bulkStatSimulated
                                : t.sms.bulkStatSent}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Summary of Reminders Grouped by Due Date */}
          {dueDateGroups.length > 0 && (
            <div className="bg-white p-4 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="font-bold text-[14px] text-[#254222] flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-[#254222]" />
                  <span>{t.sms.dueDateSummaryTitle}</span>
                </h2>
                <span className="text-xs font-semibold text-[#4A6644] bg-[#F7FAF4] px-2.5 py-0.5 rounded-full border border-[#CAE4C5]">
                  {dueDateGroups.length} {t.sms.dueDateGroupsCountSuffix}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {dueDateGroups.map((group) => {
                  const isActive = selectedDate === group.dueDateKey;
                  const seenItems: string[] = [];
                  for (const item of group.reminders) {
                    const label = `${item.animal_name || 'Animal'}${item.vaccine_name ? ` · ${item.vaccine_name}` : ''}`;
                    if (!seenItems.includes(label)) seenItems.push(label);
                  }
                  return (
                    <button
                      key={group.dueDateKey}
                      type="button"
                      onClick={() => setSelectedDate(isActive ? '' : group.dueDateKey)}
                      className={`p-3 rounded-xl border text-start transition-all cursor-pointer space-y-1.5 ${
                        isActive
                          ? 'bg-[#CAE4C5]/55 border-[#254222] ring-2 ring-[#254222]/15 shadow-2xs'
                          : 'bg-[#F7FAF4] border-[#CAE4C5] hover:bg-[#CAE4C5]/35'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5">
                          <span dir="ltr" className="font-mono font-bold text-xs text-[#254222]">
                            {group.dueDateKey}
                          </span>
                          <span className="text-[11px] text-[#4A6644]">
                            ({formatLocalizedDate(group.dueDateKey, language)})
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {group.scheduledCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/40">
                              {group.scheduledCount} {t.sms.pendingShortSuffix}
                            </span>
                          )}
                          {group.sentCount > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-[#CAE4C5] text-[#254222]">
                              {group.sentCount} {t.sms.sentShortSuffix}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="text-[11.5px] text-[#4A6644] truncate">
                        {seenItems.slice(0, 2).join(' · ')}
                        {seenItems.length > 2 ? ` (+${seenItems.length - 2})` : ''}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="bg-white rounded-2xl border border-[#CAE4C5] shadow-2xs overflow-hidden">
            {/* Mobile Card Layout (< 768px) */}
            <div className="md:hidden">
              <div className="px-4 py-2.5 bg-[#F7FAF4] border-b border-[#CAE4C5] flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2.5 text-xs font-bold text-[#254222] min-h-[36px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    disabled={selectableVisibleReminders.length === 0}
                    onChange={handleToggleSelectAllVisible}
                    className="w-4 h-4 accent-[#254222] rounded cursor-pointer disabled:opacity-40"
                  />
                  <span>{t.sms.selectAllScheduledLabel}</span>
                </label>
                <span className="text-[11.5px] font-semibold text-[#4A6644]">
                  {selectedScheduledIds.length > 0
                    ? `${selectedScheduledIds.length} ${t.sms.selectedCountSuffix}`
                    : `${filteredReminders.length}`}
                </span>
              </div>

              <div className="divide-y divide-[#CAE4C5]">
                {filteredReminders.map((r) => {
                  const phoneData = formatAlgerianPhone(r.owner_phone || r.phone_normalized || '');
                  const generatedPreview = renderReminderMessage(r, templates);
                  const dueDateKey = getReminderDueDateKey(r, config.timezone);
                  const isScheduled = r.status === 'Scheduled';
                  const isChecked = selectedScheduledIds.includes(r.id);

                  return (
                    <div
                      key={r.id}
                      className={`p-4 space-y-3 transition-colors ${
                        isChecked ? 'bg-[#CAE4C5]/25' : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <label className="pt-0.5 p-1.5 -m-1.5 inline-flex items-center justify-center cursor-pointer shrink-0">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              disabled={!isScheduled}
                              aria-label={`${t.sms.selectReminderAriaPrefix} ${r.owner_name || ''} (${r.animal_name || ''})`}
                              onChange={() => toggleReminderSelection(r.id)}
                              className="w-4 h-4 accent-[#254222] rounded cursor-pointer disabled:opacity-35"
                            />
                          </label>
                          <div className="min-w-0">
                            <div className="font-bold text-[14px] text-[#254222] truncate">
                              {r.owner_name}
                            </div>
                            <div className="text-xs text-[#4A6644] flex items-center gap-1.5 flex-wrap mt-0.5">
                              <span dir="ltr" className="font-mono">
                                {r.owner_phone}
                              </span>
                              <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-[#CAE4C5] text-[#254222]">
                                {phoneData.carrier}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                              r.status === 'Sent' || r.status === 'Delivered'
                                ? 'bg-[#CAE4C5] text-[#254222]'
                                : r.status === 'Scheduled'
                                ? 'bg-[#ECE2B1] text-[#254222]'
                                : 'bg-red-50 text-red-600'
                            }`}
                          >
                            {(r.status === 'Sent' || r.status === 'Delivered') && <CheckCircle2 className="w-3 h-3" />}
                            {r.status === 'Scheduled' && <Clock className="w-3 h-3" />}
                            {translateReminderStatus(r.status)}
                          </span>
                          <span className="text-[10.5px] font-semibold text-[#4A6644]">
                            {r.status === 'Scheduled'
                              ? config.provider_mode === 'PRODUCTION' && config.api_key_configured
                                ? t.sms.badgeRealSent
                                : t.sms.badgeSimulated
                              : r.is_simulated !== false
                              ? t.sms.badgeSimulated
                              : t.sms.badgeRealSent}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap text-xs">
                        <span className="inline-flex items-center gap-1 font-semibold text-[#254222] bg-[#F7FAF4] px-2 py-0.5 rounded-md border border-[#CAE4C5]">
                          <span>{r.species === 'Chien' ? '🐶' : '🐱'}</span>
                          <span>{r.animal_name}</span>
                        </span>
                        <span className="px-2 py-0.5 rounded-md font-semibold bg-[#CAE4C5] text-[#254222]">
                          {r.reminder_type}
                        </span>
                        {r.vaccine_name && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#ECE2B1]/80 text-[#254222] font-semibold">
                            <Syringe className="w-3 h-3 shrink-0" />
                            <span>{r.vaccine_name}</span>
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 text-[#4A6644] font-medium">
                          <span>{t.sms.dueDatePrefix}</span>
                          <span dir="ltr" className="font-mono font-bold text-[#254222]">
                            {dueDateKey}
                          </span>
                        </span>
                      </div>

                      <p className="text-[12px] text-[#4A6644] bg-[#F7FAF4] px-3 py-2 rounded-xl border border-[#CAE4C5] font-mono leading-relaxed break-words">
                        {generatedPreview}
                      </p>

                      {r.last_error && (
                        <div className="text-[11.5px] text-red-600 font-medium">{r.last_error}</div>
                      )}

                      <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                        <span className="text-[11.5px] text-[#4A6644]">
                          {t.sms.scheduledPrefix}{' '}
                          <strong className="text-[#254222]">
                            {new Date(r.scheduled_at).toLocaleString(locale, {
                              day: '2-digit',
                              month: '2-digit',
                              year: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </strong>
                        </span>

                        <div className="flex items-center gap-2 ms-auto">
                          {isScheduled && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleSendReminderNow(r)}
                                className="min-h-[38px] px-3 py-1.5 bg-[#254222] hover:bg-[#1B3219] text-white rounded-lg text-xs font-semibold cursor-pointer shadow-2xs"
                              >
                                {t.sms.sendNowBtn}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCancelReminder(r.id)}
                                className="min-h-[38px] px-2.5 py-1.5 bg-[#F7FAF4] hover:bg-red-50 text-red-600 border border-[#CAE4C5] rounded-lg text-xs font-medium cursor-pointer"
                              >
                                {t.sms.cancelBtn}
                              </button>
                            </>
                          )}
                          {r.status === 'Failed' && (
                            <button
                              type="button"
                              onClick={() => handleRetryReminder(r.id)}
                              className="min-h-[38px] px-3 py-1.5 bg-[#CAE4C5] hover:bg-[#99CC66] text-[#254222] rounded-lg text-xs font-semibold flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{t.sms.retryBtn}</span>
                            </button>
                          )}
                          {(r.status === 'Sent' || r.status === 'Delivered') && (
                            <span className="text-xs text-[#5E7F52] italic">
                              {r.is_simulated !== false ? t.sms.deliveredSimulated : t.sms.transmittedWord}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {filteredReminders.length === 0 && (
                  <div className="py-8 px-4 text-center text-[#4A6644] text-xs">
                    {t.sms.noFilteredReminders}
                  </div>
                )}
              </div>
            </div>

            {/* Desktop Table Layout (>= 768px) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-start border-collapse">
                <thead>
                  <tr className="bg-[#F7FAF4] border-b border-[#CAE4C5] text-[12px] font-bold text-[#4A6644] uppercase tracking-wider">
                    <th className="py-3 px-3 text-center w-10">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        disabled={selectableVisibleReminders.length === 0}
                        aria-label={t.sms.selectAllScheduledLabel}
                        onChange={handleToggleSelectAllVisible}
                        className="w-4 h-4 accent-[#254222] rounded cursor-pointer disabled:opacity-40"
                      />
                    </th>
                    <th className="py-3 px-4 text-start">{t.sms.colRecipient}</th>
                    <th className="py-3 px-4 text-start">{t.sms.colAnimal}</th>
                    <th className="py-3 px-4 text-start">{t.sms.colMessagePreview}</th>
                    <th className="py-3 px-4 text-start">{t.sms.colScheduledDate}</th>
                    <th className="py-3 px-4 text-start">{t.sms.colStatus}</th>
                    <th className="py-3 px-4 text-end">{t.sms.colActions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#CAE4C5] text-[13px]">
                  {filteredReminders.map((r) => {
                    const phoneData = formatAlgerianPhone(r.owner_phone || r.phone_normalized || '');
                    const generatedPreview = renderReminderMessage(r, templates);
                    const isScheduled = r.status === 'Scheduled';
                    const isChecked = selectedScheduledIds.includes(r.id);
                    return (
                      <tr
                        key={r.id}
                        className={`hover:bg-[#F7FAF4]/60 transition-colors ${
                          isChecked ? 'bg-[#CAE4C5]/25' : ''
                        }`}
                      >
                        <td className="py-3 px-3 text-center align-top">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={!isScheduled}
                            aria-label={`${t.sms.selectReminderAriaPrefix} ${r.owner_name || ''} (${r.animal_name || ''})`}
                            onChange={() => toggleReminderSelection(r.id)}
                            className="w-4 h-4 accent-[#254222] rounded cursor-pointer disabled:opacity-35 mt-1"
                          />
                        </td>

                        <td className="py-3 px-4 align-top">
                          <div className="font-bold text-[#254222]">{r.owner_name}</div>
                          <div className="text-xs text-[#4A6644] flex items-center gap-1.5 mt-0.5 flex-wrap">
                            <span dir="ltr" className="whitespace-nowrap">{r.owner_phone}</span>
                            <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-[#CAE4C5] text-[#254222]">
                              {phoneData.carrier}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-4 align-top">
                          <div className="font-semibold text-[#254222] flex items-center gap-1.5">
                            <span>{r.species === 'Chien' ? '🐶' : '🐱'}</span>
                            <span>{r.animal_name}</span>
                          </div>
                        </td>

                        <td className="py-3 px-4 align-top max-w-md">
                          <div className="flex items-center gap-1.5 flex-wrap mb-1">
                            <span className="px-2 py-0.5 rounded-md font-semibold text-xs bg-[#CAE4C5] text-[#254222] border border-[#99CC66]/40">
                              {r.reminder_type}
                            </span>
                            {r.vaccine_name && (
                              <span className="text-xs font-semibold text-[#254222]">
                                {r.vaccine_name}
                              </span>
                            )}
                            {r.due_date && (
                              <span dir="ltr" className="text-[11px] text-[#5E7F52] font-mono">
                                ({r.due_date})
                              </span>
                            )}
                          </div>
                          <p className="text-[11.5px] text-[#4A6644] bg-[#F7FAF4] px-2.5 py-1.5 rounded-lg border border-[#CAE4C5] font-mono leading-snug">
                            {generatedPreview}
                          </p>
                        </td>

                        <td className="py-3 px-4 text-[#4A6644] align-top whitespace-nowrap">
                          {new Date(r.scheduled_at).toLocaleString(locale, {
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>

                        <td className="py-3 px-4 align-top">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                              r.status === 'Sent' || r.status === 'Delivered'
                                ? 'bg-[#CAE4C5] text-[#254222]'
                                : r.status === 'Scheduled'
                                ? 'bg-[#ECE2B1] text-[#254222]'
                                : 'bg-red-50 text-red-600'
                            }`}
                          >
                            {(r.status === 'Sent' || r.status === 'Delivered') && <CheckCircle2 className="w-3.5 h-3.5" />}
                            {r.status === 'Scheduled' && <Clock className="w-3.5 h-3.5" />}
                            {translateReminderStatus(r.status)}
                          </span>
                          <div className="mt-1">
                            <span className="text-[10.5px] font-semibold text-[#4A6644]">
                              {r.status === 'Scheduled'
                                ? config.provider_mode === 'PRODUCTION' && config.api_key_configured
                                  ? t.sms.badgeRealSent
                                  : t.sms.badgeSimulated
                                : r.is_simulated !== false
                                ? t.sms.badgeSimulated
                                : t.sms.badgeRealSent}
                            </span>
                          </div>
                          {r.last_error && <div className="text-[11px] text-red-600 mt-0.5">{r.last_error}</div>}
                        </td>

                        <td className="py-3 px-4 text-end align-top">
                          <div className="flex items-center justify-end gap-2">
                            {isScheduled && (
                              <>
                                <button
                                  onClick={() => handleSendReminderNow(r)}
                                  className="px-2.5 py-1 bg-[#254222] hover:bg-[#1B3219] text-white rounded-lg text-xs font-semibold cursor-pointer shadow-2xs"
                                >
                                  {t.sms.sendNowBtn}
                                </button>
                                <button
                                  onClick={() => handleCancelReminder(r.id)}
                                  className="px-2 py-1 bg-[#F7FAF4] hover:bg-red-50 text-red-600 border border-[#CAE4C5] rounded-lg text-xs font-medium cursor-pointer"
                                >
                                  {t.sms.cancelBtn}
                                </button>
                              </>
                            )}
                            {r.status === 'Failed' && (
                              <button
                                onClick={() => handleRetryReminder(r.id)}
                                className="px-2.5 py-1 bg-[#CAE4C5] hover:bg-[#99CC66] text-[#254222] rounded-lg text-xs font-semibold flex items-center gap-1 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>{t.sms.retryBtn}</span>
                              </button>
                            )}
                            {(r.status === 'Sent' || r.status === 'Delivered') && (
                              <span className="text-xs text-[#5E7F52] italic">
                                {r.is_simulated !== false ? t.sms.deliveredSimulated : t.sms.transmittedWord}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {filteredReminders.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[#4A6644] text-xs">
                        {t.sms.noFilteredReminders}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 3. HISTORIQUE SMS */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => setLogStatusFilter('ALL')}
              className={`p-3.5 rounded-2xl border text-start transition-all cursor-pointer ${
                logStatusFilter === 'ALL'
                  ? 'bg-white border-[#254222] shadow-xs ring-2 ring-[#254222]/20'
                  : 'bg-white/80 border-[#CAE4C5] hover:bg-white'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#4A6644]">{t.sms.histAllArchived}</span>
                <History className="w-4 h-4 text-[#5E7F52]" />
              </div>
              <div className="mt-1 text-2xl font-bold text-[#254222]">{logs.length}</div>
              <div className="text-[11px] text-[#4A6644] mt-0.5">{t.sms.histAllStreams}</div>
            </button>

            <button
              type="button"
              onClick={() => setLogStatusFilter('Delivered')}
              className={`p-3.5 rounded-2xl border text-start transition-all cursor-pointer ${
                logStatusFilter === 'Delivered'
                  ? 'bg-[#CAE4C5]/55 border-[#254222] shadow-xs ring-2 ring-[#254222]/20'
                  : 'bg-white/80 border-[#CAE4C5] hover:bg-[#CAE4C5]/35'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#254222]">{t.sms.histDelivered}</span>
                <CheckCheck className="w-4 h-4 text-[#254222]" />
              </div>
              <div className="mt-1 text-2xl font-bold text-[#254222]">{countDelivered}</div>
              <div className="text-[11px] text-[#4A6644] font-medium mt-0.5">{t.sms.histReceiptsConfirmed}</div>
            </button>

            <button
              type="button"
              onClick={() => setLogStatusFilter('Sent')}
              className={`p-3.5 rounded-2xl border text-start transition-all cursor-pointer ${
                logStatusFilter === 'Sent'
                  ? 'bg-[#F7FAF4] border-[#254222] shadow-xs ring-2 ring-[#254222]/20'
                  : 'bg-white/80 border-[#CAE4C5] hover:bg-[#F7FAF4]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#254222]">{t.sms.histSent}</span>
                <Send className="w-4 h-4 text-[#5E7F52]" />
              </div>
              <div className="mt-1 text-2xl font-bold text-[#254222]">{countSent}</div>
              <div className="text-[11px] text-[#4A6644] mt-0.5">{t.sms.histInTransit}</div>
            </button>

            <button
              type="button"
              onClick={() => setLogStatusFilter('Failed')}
              className={`p-3.5 rounded-2xl border text-start transition-all cursor-pointer ${
                logStatusFilter === 'Failed'
                  ? 'bg-[#FDF2F0] border-[#9E2A2B] shadow-xs ring-2 ring-[#9E2A2B]/20'
                  : 'bg-white/80 border-[#CAE4C5] hover:bg-[#FDF2F0]/60'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#7A1E1F]">{t.sms.histFailed}</span>
                <XCircle className="w-4 h-4 text-[#9E2A2B]" />
              </div>
              <div className="mt-1 text-2xl font-bold text-[#9E2A2B]">{countFailed}</div>
              <div className="text-[11px] text-[#7A1E1F] mt-0.5">{t.sms.histUndelivered}</div>
            </button>
          </div>

          <div className="bg-white p-4 rounded-2xl border border-[#CAE4C5] shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative flex-1">
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder={t.sms.histSearchPlaceholder}
                className="w-full px-4 py-2 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-sm focus:outline-none focus:border-[#254222] focus:bg-white text-[#254222]"
              />
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setLogStatusFilter('ALL')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  logStatusFilter === 'ALL'
                    ? 'bg-[#254222] text-white shadow-2xs'
                    : 'bg-[#F7FAF4] text-[#4A6644] hover:bg-[#CAE4C5]/60 border border-[#CAE4C5]'
                }`}
              >
                {t.sms.histAllFilter} ({logs.length})
              </button>
              <button
                type="button"
                onClick={() => setLogStatusFilter('Delivered')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  logStatusFilter === 'Delivered'
                    ? 'bg-[#CAE4C5] text-[#254222] border border-[#254222] ring-2 ring-[#254222]/20 shadow-2xs'
                    : 'bg-[#F7FAF4] text-[#254222] hover:bg-[#CAE4C5]/60 border border-[#CAE4C5]'
                }`}
              >
                <CheckCheck className="w-3.5 h-3.5 text-[#254222]" />
                <span>{t.sms.histDeliveredFilter} ({countDelivered})</span>
              </button>
              <button
                type="button"
                onClick={() => setLogStatusFilter('Sent')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  logStatusFilter === 'Sent'
                    ? 'bg-[#F7FAF4] text-[#254222] border border-[#254222] ring-2 ring-[#254222]/20 shadow-2xs'
                    : 'bg-[#F7FAF4] text-[#4A6644] hover:bg-[#CAE4C5]/60 border border-[#CAE4C5]'
                }`}
              >
                <Send className="w-3.5 h-3.5 text-[#5E7F52]" />
                <span>{t.sms.histSentFilter} ({countSent})</span>
              </button>
              <button
                type="button"
                onClick={() => setLogStatusFilter('Failed')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  logStatusFilter === 'Failed'
                    ? 'bg-[#FDF2F0] text-[#7A1E1F] border border-[#9E2A2B] ring-2 ring-[#9E2A2B]/20 shadow-2xs'
                    : 'bg-[#F7FAF4] text-[#4A6644] hover:bg-[#FDF2F0] border border-[#CAE4C5]'
                }`}
              >
                <XCircle className="w-3.5 h-3.5 text-[#9E2A2B]" />
                <span>{t.sms.histFailedFilter} ({countFailed})</span>
              </button>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#CAE4C5] shadow-2xs overflow-hidden divide-y divide-[#CAE4C5]">
            {filteredLogs.map((log) => (
              <div
                key={log.id}
                className="p-4 hover:bg-[#F7FAF4]/50 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="space-y-1.5 flex-1 min-w-0 pe-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-[14px] text-[#254222]">{log.recipient_name}</span>
                    <span dir="ltr" className="text-xs font-mono text-[#4A6644] bg-[#F7FAF4] px-2 py-0.5 rounded border border-[#CAE4C5]">
                      {log.recipient_phone}
                    </span>
                    {log.animal_name && (
                      <span className="text-xs px-2 py-0.5 rounded bg-[#CAE4C5] text-[#254222] font-medium">
                        {t.sms.patientPrefix} {log.animal_name}
                      </span>
                    )}
                    <span className="text-[11px] text-[#5E7F52]">
                      {new Date(log.created_at).toLocaleString(locale)}
                    </span>
                  </div>

                  <p className="text-[13px] text-[#254222] bg-[#F7FAF4] p-2.5 rounded-xl border border-[#CAE4C5] font-mono leading-relaxed">
                    {log.message_content}
                  </p>

                  <div className="flex items-center gap-3 text-xs text-[#4A6644] flex-wrap">
                    <span>{t.sms.formatPrefix} <strong className="text-[#254222]">{log.encoding}</strong></span>
                    <span>&bull;</span>
                    <span>{t.sms.segmentsPrefix} <strong className="text-[#5E7F52]">{log.segment_count} SMS</strong></span>
                    {log.category && (
                      <>
                        <span>&bull;</span>
                        <span className="text-[11px] px-2 py-0.2 rounded bg-[#CAE4C5] text-[#254222] font-medium">
                          {log.category}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex md:flex-col items-center md:items-end justify-between gap-2 shrink-0">
                  {renderLogStatusBadge(log.status)}
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                      log.is_simulated !== false
                        ? 'bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/50'
                        : 'bg-[#254222] text-white'
                    }`}
                  >
                    {log.is_simulated !== false ? t.sms.badgeSimulated : t.sms.badgeRealSent}
                  </span>
                  {log.provider_response && (
                    <button
                      onClick={() => setSelectedLogPayload(log)}
                      className="text-xs text-[#5E7F52] hover:underline cursor-pointer font-medium"
                    >
                      {t.sms.payloadDetailsBtn} &rarr;
                    </button>
                  )}
                </div>
              </div>
            ))}

            {filteredLogs.length === 0 && (
              <div className="p-8 text-center text-[#4A6644] text-xs">
                {t.sms.noFilteredLogs}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. MODÈLES DE MESSAGES */}
      {activeTab === 'templates' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-white p-5 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-4">
            <h2 className="font-bold text-[16px] text-[#254222] flex items-center gap-2">
              <FileText className="w-5 h-5 text-[#254222]" />
              <span>{t.sms.savedTemplatesTitle}</span>
            </h2>

            <div className="space-y-2">
              {templates.map((tpl) => {
                const tplLang = tpl.language || 'fr';
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      setSelectedTemplate(tpl);
                      setTemplateTitle(tpl.title);
                      setTemplateContent(tpl.content);
                      setTemplateCategory(tpl.category);
                      setTemplateLanguage(tplLang);
                      textareaInteractedRef.current = false;
                    }}
                    className={`w-full p-3 rounded-xl border text-start cursor-pointer transition-all ${
                      selectedTemplate?.id === tpl.id
                        ? 'bg-[#CAE4C5]/60 border-[#254222] shadow-2xs'
                        : 'border-[#CAE4C5] hover:bg-[#F7FAF4]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-bold text-xs text-[#254222] truncate max-w-full">
                        {tpl.title}
                      </span>
                      <div className="flex items-center gap-1 shrink-0 flex-wrap">
                        {tpl.is_default && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/60">
                            <Sparkles className="w-2.5 h-2.5" />
                            <span>{t.sms.standardTemplateBadge}</span>
                          </span>
                        )}
                        <span
                          dir="ltr"
                          className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#CAE4C5]/70 text-[#254222] border border-[#CAE4C5] uppercase"
                        >
                          {tplLang}
                        </span>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-white text-[#254222] border border-[#CAE4C5]">
                          {tpl.category}
                        </span>
                      </div>
                    </div>
                    <p
                      dir={tplLang === 'ar' ? 'rtl' : 'ltr'}
                      className="text-xs text-[#4A6644] line-clamp-2 mt-1.5"
                    >
                      {tpl.content}
                    </p>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                const draftLang: 'fr' | 'ar' = language === 'ar' ? 'ar' : 'fr';
                setSelectedTemplate(null);
                setTemplateTitle(t.sms.newTemplateDefaultTitle);
                setTemplateContent(t.sms.newTemplateDefaultContent);
                setTemplateCategory('VACCINATION');
                setTemplateLanguage(draftLang);
                textareaInteractedRef.current = false;
              }}
              className="w-full py-2.5 min-h-[44px] sm:min-h-0 border border-dashed border-[#99CC66] hover:bg-[#F7FAF4] text-[#254222] rounded-xl text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{t.sms.createTemplateBtn}</span>
            </button>
          </div>

          <div className="lg:col-span-2 bg-white p-4 sm:p-6 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-bold text-[16px] text-[#254222] flex items-center gap-2">
                  <FileText className="w-5 h-5 text-[#254222]" />
                  <span>{t.sms.templateEditorTitle}</span>
                </h2>
                {isEditorStandardTemplate && (
                  <span
                    data-testid="standard-template-badge"
                    className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#ECE2B1] text-[#254222] border border-[#99CC66]/70"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>{t.sms.standardTemplateBadge}</span>
                  </span>
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5">
                <div className="flex items-center justify-between sm:justify-start gap-2">
                  <span className="text-xs text-[#4A6644]">{t.sms.templateLanguageLabel}</span>
                  <div
                    role="group"
                    aria-label={t.sms.templateLanguageLabel}
                    className="inline-flex rounded-lg border border-[#CAE4C5] bg-[#F7FAF4] p-0.5"
                  >
                    <button
                      type="button"
                      dir="ltr"
                      aria-pressed={templateLanguage === 'fr'}
                      onClick={() => setTemplateLanguage('fr')}
                      className={`px-2.5 py-1 min-h-[34px] sm:min-h-0 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                        templateLanguage === 'fr'
                          ? 'bg-[#254222] text-white shadow-2xs'
                          : 'text-[#4A6644] hover:text-[#254222]'
                      }`}
                    >
                      FR
                    </button>
                    <button
                      type="button"
                      dir="ltr"
                      aria-pressed={templateLanguage === 'ar'}
                      onClick={() => setTemplateLanguage('ar')}
                      className={`px-2.5 py-1 min-h-[34px] sm:min-h-0 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                        templateLanguage === 'ar'
                          ? 'bg-[#254222] text-white shadow-2xs'
                          : 'text-[#4A6644] hover:text-[#254222]'
                      }`}
                    >
                      AR
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-start gap-2">
                  <label htmlFor="sms-template-category" className="text-xs text-[#4A6644]">
                    {t.sms.categoryLabel}
                  </label>
                  <select
                    id="sms-template-category"
                    value={templateCategory}
                    onChange={(e) => setTemplateCategory(e.target.value as any)}
                    className="px-3 py-1.5 min-h-[38px] sm:min-h-0 bg-[#F7FAF4] border border-[#CAE4C5] rounded-lg text-[16px] sm:text-xs font-bold text-[#254222]"
                  >
                    <option value="VACCINATION">{t.sms.catVaccination}</option>
                    <option value="APPOINTMENT">{t.sms.catAppointment}</option>
                    <option value="POST_OP">{t.sms.catPostOp}</option>
                    <option value="URGENCE">{t.sms.catUrgence}</option>
                  </select>
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="sms-template-title" className="block text-xs font-bold text-[#4A6644] mb-1">
                {t.sms.templateTitleLabel}
              </label>
              <input
                id="sms-template-title"
                type="text"
                dir={templateLanguage === 'ar' ? 'rtl' : 'ltr'}
                value={templateTitle}
                onChange={(e) => setTemplateTitle(e.target.value)}
                className="w-full px-3 py-2 min-h-[44px] sm:min-h-0 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-[16px] sm:text-sm font-semibold text-[#254222]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#4A6644] mb-1.5">
                {t.sms.dynamicTagsLabel}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {['{proprietaire}', '{animal}', '{date}', '{heure}', '{vaccin}', '{cabinet}', '{telephone_cabinet}'].map(
                  (tag) => (
                    <button
                      key={tag}
                      type="button"
                      dir="ltr"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleInsertTag(tag)}
                      className="px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 rounded-lg bg-[#CAE4C5] hover:bg-[#99CC66] text-[#254222] text-xs font-mono font-semibold transition-colors cursor-pointer border border-[#CAE4C5]"
                    >
                      + {tag}
                    </button>
                  )
                )}
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label htmlFor="sms-template-content" className="text-xs font-bold text-[#4A6644]">
                  {t.sms.smsTextLabel}
                </label>
                <div className="flex items-center gap-2 text-xs">
                  <span className={`font-bold ${templateCalc.containsUnicode ? 'text-amber-600' : 'text-[#5E7F52]'}`}>
                    {templateCalc.encoding}
                  </span>
                  <span>&bull;</span>
                  <span>{templateCalc.characterCount} {t.sms.charsWord}</span>
                  <span>&bull;</span>
                  <span className="font-bold text-[#254222]">{templateCalc.segmentCount} SMS</span>
                </div>
              </div>

              <textarea
                id="sms-template-content"
                ref={templateTextareaRef}
                dir={templateLanguage === 'ar' ? 'rtl' : 'ltr'}
                value={templateContent}
                onFocus={() => {
                  textareaInteractedRef.current = true;
                }}
                onClick={() => {
                  textareaInteractedRef.current = true;
                }}
                onKeyUp={() => {
                  textareaInteractedRef.current = true;
                }}
                onSelect={() => {
                  textareaInteractedRef.current = true;
                }}
                onChange={(e) => {
                  textareaInteractedRef.current = true;
                  setTemplateContent(e.target.value);
                }}
                rows={4}
                className="w-full p-3 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-[16px] sm:text-sm font-mono focus:outline-none focus:border-[#254222] focus:bg-white text-[#254222]"
              />

              <div className="flex items-center justify-between mt-1 text-xs text-[#4A6644] gap-2 flex-wrap">
                <span>
                  {t.sms.remainingInSegmentPrefix} <strong>{templateCalc.remainingInCurrentSegment}</strong>
                </span>
                {templateCalc.containsUnicode && (
                  <span className="text-amber-600 font-semibold flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {t.sms.nonGsmWarning}
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-[#4A6644] mt-0.5">{t.sms.standardTemplateHint}</p>
            </div>

            <div className="bg-[#F7FAF4] p-4 rounded-xl border border-[#CAE4C5] space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#4A6644] uppercase tracking-wider">
                  {t.sms.previewLabel}
                </span>

                <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2 min-w-0">
                  <label
                    htmlFor="sms-preview-patient"
                    className="text-xs font-semibold text-[#4A6644] shrink-0"
                  >
                    {t.sms.previewPatientLabel}
                  </label>
                  <select
                    id="sms-preview-patient"
                    value={effectivePreviewPatientId}
                    onChange={(e) => setPreviewPatientId(e.target.value)}
                    className="w-full sm:w-auto sm:max-w-[280px] min-w-0 px-2.5 py-1.5 min-h-[40px] sm:min-h-0 bg-white border border-[#CAE4C5] rounded-lg text-[16px] sm:text-xs font-semibold text-[#254222]"
                  >
                    {patients.map((p) => {
                      const owner = clients.find((c) => c.id === p.ownerId);
                      return (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.species}) — {owner?.name || p.ownerName}
                        </option>
                      );
                    })}
                    <option value="">{t.sms.previewSampleFallbackOption}</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 text-[11px] text-[#4A6644]">
                <span className="px-2 py-0.5 rounded-md bg-white border border-[#CAE4C5]">
                  <strong className="text-[#254222]">{t.sms.previewOwnerPrefix}</strong> {previewOwnerName}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-white border border-[#CAE4C5]">
                  <strong className="text-[#254222]">{t.sms.previewAnimalPrefix}</strong> {previewAnimalName}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-white border border-[#CAE4C5]">
                  <strong className="text-[#254222]">{t.sms.previewVaccinePrefix}</strong> {previewVaccineName}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-white border border-[#CAE4C5]">
                  <strong className="text-[#254222]">{t.sms.previewDatePrefix}</strong>{' '}
                  <span dir="ltr">{previewDueDate}</span>
                </span>
              </div>

              <p
                dir={templateLanguage === 'ar' ? 'rtl' : 'ltr'}
                data-testid="template-live-preview"
                className="text-xs sm:text-[13px] text-[#254222] font-mono leading-relaxed bg-white p-3 rounded-lg border border-[#CAE4C5] whitespace-pre-wrap break-words"
              >
                {renderedTemplatePreview}
              </p>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={handleRequestResetStandard}
                className="px-4 py-2.5 min-h-[44px] sm:min-h-0 rounded-xl border border-[#CAE4C5] bg-[#F7FAF4] hover:bg-[#ECE2B1]/60 text-[#254222] font-semibold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t.sms.resetStandardBtn}</span>
              </button>

              <button
                type="button"
                onClick={handleSaveTemplate}
                className="bg-[#254222] hover:bg-[#1B3219] text-white px-5 py-2.5 min-h-[44px] sm:min-h-0 rounded-xl font-semibold text-xs transition-colors cursor-pointer shadow-xs"
              >
                {t.sms.saveTemplateBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. PARAMÈTRES & ABONNEMENT */}
      {activeTab === 'settings' && (
        <form onSubmit={handleSaveConfig} className="space-y-6 max-w-4xl">
          <div className="bg-white p-6 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-4">
            <h2 className="font-bold text-[16px] text-[#254222] flex items-center gap-2">
              <Smartphone className="w-5 h-5 text-[#254222]" />
              <span>{t.sms.telecomGatewayTitle}</span>
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  id: 'Ooredoo_Business_Algeria',
                  name: t.sms.provOoredooName,
                  tag: t.sms.provOoredooTag,
                  desc: t.sms.provOoredooDesc,
                },
                {
                  id: 'Mobilis_Entreprise',
                  name: t.sms.provMobilisName,
                  tag: t.sms.provMobilisTag,
                  desc: t.sms.provMobilisDesc,
                },
                {
                  id: 'Djezzy_Enterprise',
                  name: t.sms.provDjezzyName,
                  tag: t.sms.provDjezzyTag,
                  desc: t.sms.provDjezzyDesc,
                },
                {
                  id: 'Simulateur_MyVet',
                  name: t.sms.provSimName,
                  tag: t.sms.provSimTag,
                  desc: t.sms.provSimDesc,
                },
              ].map((prov) => (
                <label
                  key={prov.id}
                  className={`p-4 rounded-xl border flex flex-col justify-between cursor-pointer transition-all ${
                    config.active_provider === prov.id
                      ? 'bg-[#CAE4C5]/60 border-[#254222] shadow-2xs'
                      : 'border-[#CAE4C5] hover:bg-[#F7FAF4]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-sm text-[#254222]">{prov.name}</span>
                    <input
                      type="radio"
                      name="active_provider"
                      checked={config.active_provider === prov.id}
                      onChange={() => setConfig({ ...config, active_provider: prov.id })}
                      className="accent-[#254222]"
                    />
                  </div>
                  <span className="text-[10px] font-bold text-[#5E7F52] mt-1">{prov.tag}</span>
                  <p className="text-xs text-[#4A6644] mt-2">{prov.desc}</p>
                </label>
              ))}
            </div>
          </div>

          <div className="bg-white p-6 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-4">
            <h2 className="font-bold text-[16px] text-[#254222] flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#254222]" />
              <span>{t.sms.execModeTitle}</span>
            </h2>

            <div className="flex flex-col sm:flex-row gap-4">
              <label className="flex items-center gap-2 text-sm font-semibold text-[#254222] cursor-pointer">
                <input
                  type="radio"
                  name="provider_mode"
                  value="TEST"
                  checked={config.provider_mode === 'TEST'}
                  onChange={() => setConfig({ ...config, provider_mode: 'TEST' })}
                  className="accent-[#254222]"
                />
                <span>{t.sms.execModeTestLabel}</span>
              </label>

              <label className="flex items-center gap-2 text-sm font-semibold text-[#4A6644] cursor-pointer">
                <input
                  type="radio"
                  name="provider_mode"
                  value="PRODUCTION"
                  checked={config.provider_mode === 'PRODUCTION'}
                  onChange={() => setConfig({ ...config, provider_mode: 'PRODUCTION' })}
                  className="accent-[#254222]"
                />
                <span>{t.sms.execModeProdLabel}</span>
              </label>
            </div>
          </div>

          <div className="bg-white p-6 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-4">
            <h2 className="font-bold text-[16px] text-[#254222] flex items-center gap-2">
              <Clock className="w-5 h-5 text-[#254222]" />
              <span>{t.sms.allowedWindowTitle}</span>
            </h2>
            <p className="text-xs text-[#4A6644]">
              {t.sms.allowedWindowDesc}
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-[#4A6644] mb-1">{t.sms.startHourLabel}</label>
                <input
                  type="number"
                  dir="ltr"
                  min={6}
                  max={12}
                  value={config.sending_start_hour}
                  onChange={(e) => setConfig({ ...config, sending_start_hour: parseInt(e.target.value, 10) || 8 })}
                  className="w-full px-3 py-2 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-sm font-bold text-[#254222]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#4A6644] mb-1">{t.sms.endHourLabel}</label>
                <input
                  type="number"
                  dir="ltr"
                  min={18}
                  max={23}
                  value={config.sending_end_hour}
                  onChange={(e) => setConfig({ ...config, sending_end_hour: parseInt(e.target.value, 10) || 20 })}
                  className="w-full px-3 py-2 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-sm font-bold text-[#254222]"
                />
              </div>
            </div>
          </div>

          <div className="bg-white p-6 rounded-2xl border border-[#CAE4C5] shadow-2xs space-y-4">
            <h2 className="font-bold text-[16px] text-[#254222] flex items-center gap-2">
              <Calendar className="w-5 h-5 text-[#254222]" />
              <span>{t.sms.autoRulesTitle}</span>
            </h2>

            <div className="space-y-3">
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.enable_vaccination_reminders}
                  onChange={(e) => setConfig({ ...config, enable_vaccination_reminders: e.target.checked })}
                  className="w-4 h-4 accent-[#254222] rounded"
                />
                <span className="text-sm font-semibold text-[#254222]">
                  {t.sms.ruleVaccinesPrefix} ({config.vaccination_intervals || '7,3,1'} {t.sms.ruleVaccinesSuffix})
                </span>
              </label>

              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.enable_appointment_reminders}
                  onChange={(e) => setConfig({ ...config, enable_appointment_reminders: e.target.checked })}
                  className="w-4 h-4 accent-[#254222] rounded"
                />
                <span className="text-sm font-semibold text-[#254222]">
                  {t.sms.ruleAptsPrefix} {config.appointment_interval_hours || 24} {t.sms.ruleAptsSuffix}
                </span>
              </label>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              className="bg-[#254222] hover:bg-[#1B3219] text-white px-6 py-2.5 rounded-xl font-bold text-sm transition-colors cursor-pointer shadow-xs"
            >
              {t.sms.saveSettingsBtn}
            </button>
          </div>
        </form>
      )}

      {/* Manual Compose Modal */}
      <Modal
        isOpen={isManualModalOpen}
        onClose={() => setIsManualModalOpen(false)}
        title={t.sms.manualModalTitle}
      >
        <form onSubmit={handleSendManualSms} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#4A6644] mb-1">
                {t.sms.manualSelectOwnerLabel}
              </label>
              <select
                value={manualOwnerId}
                onChange={(e) => handleSelectManualOwner(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#CAE4C5] rounded-xl text-xs font-semibold text-[#254222]"
              >
                <option value="">{t.sms.manualSelectOwnerPlaceholder}</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.phone})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#4A6644] mb-1">
                {t.sms.manualSelectAnimalLabel}
              </label>
              <select
                value={manualAnimalId}
                onChange={(e) => handleSelectManualAnimal(e.target.value)}
                disabled={!manualOwnerId}
                className="w-full px-3 py-2 bg-white border border-[#CAE4C5] rounded-xl text-xs font-semibold text-[#254222] disabled:opacity-50"
              >
                <option value="">--</option>
                {patients
                  .filter((p) => p.ownerId === manualOwnerId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.species})
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#4A6644] mb-1">{t.sms.manualOwnerNameLabel}</label>
              <input
                type="text"
                required
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                className="w-full px-3 py-2 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-xs font-semibold text-[#254222]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#4A6644] mb-1">
                {t.sms.manualPhoneLabel}
              </label>
              <input
                type="text"
                dir="ltr"
                required
                value={manualRecipient}
                onChange={(e) => setManualRecipient(e.target.value)}
                className="w-full px-3 py-2 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-xs font-semibold text-[#254222] font-mono"
              />
            </div>
          </div>

          <div className="flex items-end gap-3">
            <div className="flex-1">
              <label className="block text-xs font-bold text-[#4A6644] mb-1">{t.sms.manualAnimalLabel}</label>
              <input
                type="text"
                value={manualAnimal}
                onChange={(e) => setManualAnimal(e.target.value)}
                className="w-full px-3 py-2 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-xs font-semibold text-[#254222]"
              />
            </div>
            <button
              type="button"
              onClick={() =>
                setManualMessage(
                  buildStandardMessageForSelection(manualName, manualAnimal, manualAnimalId || undefined)
                )
              }
              className="px-3 py-2 bg-[#CAE4C5] hover:bg-[#99CC66] text-[#254222] rounded-xl text-xs font-bold cursor-pointer shrink-0"
            >
              {t.sms.manualUseTemplateBtn}
            </button>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-bold text-[#4A6644]">{t.sms.manualMsgLabel}</label>
              <span className="text-xs font-semibold text-[#5E7F52]">
                {manualCalc.encoding} &bull; {manualCalc.characterCount} ({manualCalc.segmentCount} SMS)
              </span>
            </div>
            <textarea
              required
              rows={4}
              value={manualMessage}
              onChange={(e) => setManualMessage(e.target.value)}
              className="w-full p-3 bg-[#F7FAF4] border border-[#CAE4C5] rounded-xl text-xs font-mono text-[#254222]"
            />
          </div>

          <div className="p-3 bg-[#ECE2B1]/60 border border-[#99CC66]/40 rounded-xl text-xs text-[#254222] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#254222] shrink-0" />
            <span>
              {config.provider_mode === 'PRODUCTION'
                ? config.api_key_configured
                  ? t.sms.manualModeProdInfo
                  : t.sms.productionMissingKeysDesc
                : t.sms.manualModeTestInfo}
            </span>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIsManualModalOpen(false)}
              className="px-4 py-2 border border-[#CAE4C5] rounded-xl text-xs font-semibold text-[#4A6644] hover:bg-[#F7FAF4] cursor-pointer"
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              disabled={isSendingManual}
              className="px-5 py-2 bg-[#254222] hover:bg-[#1B3219] text-white rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {isSendingManual ? t.sms.sendingMsgBtn : t.sms.sendMsgBtn}
            </button>
          </div>
        </form>
      </Modal>

      {/* Payload Inspection Modal */}
      <Modal
        isOpen={!!selectedLogPayload}
        onClose={() => setSelectedLogPayload(null)}
        title={t.sms.payloadModalTitle}
      >
        {selectedLogPayload && (
          <div className="space-y-3 text-xs">
            <div className="p-3 bg-[#F7FAF4] rounded-xl border border-[#CAE4C5] space-y-2">
              <div className="flex items-center justify-between pb-2 border-b border-[#CAE4C5]/70">
                <span className="font-bold text-[#4A6644]">{t.sms.payloadRoutingStatus}</span>
                {renderLogStatusBadge(selectedLogPayload.status)}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                <div>
                  <strong className="text-[#4A6644]">{t.sms.payloadRecordId}</strong>{' '}
                  <span dir="ltr" className="font-mono text-[#254222]">{selectedLogPayload.id}</span>
                </div>
                <div>
                  <strong className="text-[#4A6644]">{t.sms.payloadSentAt}</strong>{' '}
                  <span className="text-[#254222]">{new Date(selectedLogPayload.created_at).toLocaleString(locale)}</span>
                </div>
              </div>
              <div>
                <strong className="text-[#4A6644]">{t.sms.payloadRecipient}</strong>{' '}
                <span className="text-[#254222]">{selectedLogPayload.recipient_name}</span> (
                <span dir="ltr" className="font-mono text-[#254222]">{selectedLogPayload.recipient_phone}</span>)
              </div>
              <div>
                <strong className="text-[#4A6644]">{t.sms.payloadEncodingVolume}</strong>{' '}
                <span className="text-[#254222]">
                  {selectedLogPayload.encoding} &bull; {selectedLogPayload.segment_count} SMS
                </span>
              </div>
            </div>

            <div>
              <span className="font-bold text-[#4A6644] block mb-1">{t.sms.payloadRawResponse}</span>
              <pre dir="ltr" className="p-3 bg-[#162914] text-[#CAE4C5] rounded-xl overflow-x-auto text-[11px] font-mono text-left">
                {JSON.stringify(safeParseJson(selectedLogPayload.provider_response), null, 2)}
              </pre>
            </div>
          </div>
        )}
      </Modal>

      {/* Reset Standard Template Confirmation Modal */}
      <Modal
        isOpen={isResetConfirmOpen}
        onClose={() => setIsResetConfirmOpen(false)}
        title={t.sms.resetConfirmTitle}
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-[#ECE2B1]/60 border border-[#99CC66]/50 flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-[#254222] shrink-0 mt-0.5" />
            <p className="text-xs sm:text-[13px] text-[#254222] leading-relaxed">
              {t.sms.resetConfirmDesc}
            </p>
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setIsResetConfirmOpen(false)}
              className="px-4 py-2.5 min-h-[44px] sm:min-h-0 border border-[#CAE4C5] rounded-xl text-xs font-semibold text-[#4A6644] hover:bg-[#F7FAF4] cursor-pointer"
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              onClick={applyStandardTemplateReset}
              className="px-4 py-2.5 min-h-[44px] sm:min-h-0 bg-[#254222] hover:bg-[#1B3219] text-white rounded-xl text-xs font-bold cursor-pointer flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t.sms.resetConfirmActionBtn}</span>
            </button>
          </div>
        </div>
      </Modal>

      {/* Pre-Send Bulk Review & Confirmation Modal */}
      <Modal
        isOpen={isBulkReviewOpen}
        onClose={() => {
          if (!isBulkSending) setIsBulkReviewOpen(false);
        }}
        title={t.sms.bulkReviewModalTitle}
        maxWidth="max-w-2xl"
      >
        {(() => {
          const reviewItems = buildBulkReviewItems(
            bulkReviewTargets,
            templates,
            config.timezone
          );
          const isProductionMode = config.provider_mode === 'PRODUCTION';

          return (
            <div className="space-y-4">
              {/* Mode Warning Banner */}
              {isProductionMode ? (
                <div
                  data-testid="bulk-mode-banner"
                  className="p-3.5 rounded-xl bg-[#FDF2F0] border border-[#E8B4B8] text-[#7A1E1F] space-y-1.5"
                >
                  <div className="flex items-center gap-2 font-bold text-xs sm:text-[13px]">
                    <ShieldCheck className="w-4 h-4 shrink-0 text-[#9E2A2B]" />
                    <span>{t.sms.bulkReviewProdModeTitle}</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] bg-[#254222] text-white">
                      {config.active_provider.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed">{t.sms.bulkReviewProdModeWarning}</p>
                  {!config.api_key_configured && (
                    <p className="text-[11px] font-semibold">{t.sms.bulkReviewProdNoKeysHint}</p>
                  )}
                </div>
              ) : (
                <div
                  data-testid="bulk-mode-banner"
                  className="p-3.5 rounded-xl bg-[#ECE2B1]/75 border border-[#99CC66]/70 text-[#254222] space-y-1"
                >
                  <div className="flex items-center gap-2 font-bold text-xs sm:text-[13px]">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-[#254222]" />
                    <span>{t.sms.bulkReviewTestModeTitle}</span>
                  </div>
                  <p className="text-xs leading-relaxed">{t.sms.bulkReviewTestModeWarning}</p>
                </div>
              )}

              {/* Selection count & instructions */}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-semibold text-[#4A6644]">
                  {t.sms.bulkReviewSubtitlePrefix}
                </span>
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#CAE4C5] text-[#254222]">
                  {reviewItems.length} {t.sms.bulkReviewCountSuffix}
                </span>
              </div>

              {/* Recipient & Message Review List */}
              <div className="max-h-[45vh] overflow-y-auto space-y-2.5 pe-1">
                {reviewItems.map((item) => (
                  <div
                    key={item.id}
                    data-testid="bulk-review-item"
                    className="p-3.5 rounded-xl bg-[#F7FAF4] border border-[#CAE4C5] space-y-2"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="font-bold text-xs sm:text-[13px] text-[#254222]">
                          {item.ownerName}
                        </span>
                        <span dir="ltr" className="text-xs font-mono text-[#4A6644]">
                          {item.phone}
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#CAE4C5] text-[#254222]">
                          {item.carrier}
                        </span>
                      </div>

                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#254222] bg-white px-2 py-0.5 rounded-md border border-[#CAE4C5] self-start sm:self-auto shrink-0">
                        <span>{item.species === 'Chien' ? '🐶' : '🐱'}</span>
                        <span>{item.animalName}</span>
                      </span>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap text-[11.5px]">
                      {item.vaccineName && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#ECE2B1]/80 text-[#254222] font-semibold">
                          <Syringe className="w-3 h-3 shrink-0" />
                          <span>{item.vaccineName}</span>
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-md bg-[#CAE4C5]/70 text-[#254222] font-semibold">
                        {item.reminderType}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[#4A6644]">
                        <Calendar className="w-3 h-3 shrink-0" />
                        <span>{t.sms.bulkReminderDatePrefix}</span>
                        <strong dir="ltr" className="font-mono text-[#254222]">
                          {item.dueDateKey}
                        </strong>
                      </span>
                    </div>

                    <p
                      dir={item.preferredLanguage === 'ar' ? 'rtl' : 'ltr'}
                      className="text-xs font-mono text-[#254222] bg-white p-2.5 rounded-lg border border-[#CAE4C5] leading-relaxed whitespace-pre-wrap break-words"
                    >
                      {item.message}
                    </p>
                  </div>
                ))}
              </div>

              {/* Actions */}
              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-[#CAE4C5]">
                <button
                  type="button"
                  disabled={isBulkSending}
                  onClick={() => setIsBulkReviewOpen(false)}
                  className="px-4 py-2.5 min-h-[44px] sm:min-h-0 border border-[#CAE4C5] rounded-xl text-xs font-semibold text-[#4A6644] hover:bg-[#F7FAF4] cursor-pointer disabled:opacity-50"
                >
                  {t.common.cancel}
                </button>
                <button
                  type="button"
                  disabled={isBulkSending || reviewItems.length === 0}
                  onClick={handleConfirmBulkSend}
                  className={`px-5 py-2.5 min-h-[44px] sm:min-h-0 rounded-xl text-xs font-bold cursor-pointer flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-50 ${
                    isProductionMode
                      ? 'bg-[#254222] hover:bg-[#1B3219] text-white'
                      : 'bg-[#99CC66] hover:bg-[#88BB55] text-[#254222]'
                  }`}
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {isBulkSending
                      ? t.sms.sendingBulkBtn
                      : `${
                          isProductionMode
                            ? t.sms.bulkConfirmSendProdBtn
                            : t.sms.bulkConfirmSendSimBtn
                        } (${reviewItems.length})`}
                  </span>
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>
    </div>
  );
};
