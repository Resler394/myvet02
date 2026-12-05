import test from 'node:test';
import assert from 'node:assert/strict';
import {
  renderReminderMessage,
  renderSmsTemplate,
  STANDARD_VACCINATION_TEMPLATE_CONTENT,
} from './smsTemplate';
import type { SmsTemplate } from '../types/domain';

test('renderSmsTemplate replaces double-brace English placeholders', () => {
  const rendered = renderSmsTemplate(STANDARD_VACCINATION_TEMPLATE_CONTENT, {
    ownerName: 'Fatima Mansouri',
    animalName: 'Nina',
    vaccineName: 'CHPPi-L',
    dueDate: '2026-09-20',
  });

  assert.equal(rendered.includes('Fatima Mansouri'), true);
  assert.equal(rendered.includes('Nina'), true);
  assert.equal(rendered.includes('CHPPi-L'), true);
  assert.equal(rendered.includes('2026-09-20'), true);
  assert.equal(rendered.includes('{{'), false);
});

test('renderSmsTemplate replaces single-brace French alias placeholders seamlessly', () => {
  const rendered = renderSmsTemplate(
    'Bonjour {proprietaire}, rappel {vaccin} pour {animal} prévu le {date}. Cabinet {cabinet}.',
    {
      ownerName: 'Karim Benali',
      animalName: 'Simba',
      vaccineName: 'Antirabique',
      dueDate: '2026-10-05',
      clinicName: 'My Vet Ouled Fayet',
    }
  );

  assert.equal(
    rendered,
    'Bonjour Karim Benali, rappel Antirabique pour Simba prévu le 2026-10-05. Cabinet My Vet Ouled Fayet.'
  );
});

test('renderReminderMessage selects matching clinic template and injects reminder fields', () => {
  const templates: SmsTemplate[] = [
    {
      id: 'tpl-vac-fr',
      category: 'VACCINATION',
      title: 'Standard FR',
      content: 'Bonjour {proprietaire} — {animal} ({vaccin}) le {date}',
      language: 'fr',
      is_default: true,
    },
    {
      id: 'tpl-vac-ar',
      category: 'VACCINATION',
      title: 'Standard AR',
      content: 'مرحبا {{ownerName}} — {{animalName}} ({{vaccineName}}) يوم {{dueDate}}',
      language: 'ar',
      is_default: false,
    },
  ];

  const frMsg = renderReminderMessage(
    {
      reminder_type: 'VACCINATION_3D',
      preferred_language: 'fr',
      owner_name: 'Nabil Khelifi',
      animal_name: 'Luna',
      vaccine_name: 'Typhus-Coryza',
      due_date: '2026-11-12',
    },
    templates
  );
  assert.equal(frMsg, 'Bonjour Nabil Khelifi — Luna (Typhus-Coryza) le 2026-11-12');

  const arMsg = renderReminderMessage(
    {
      reminder_type: 'VACCINATION_1D',
      preferred_language: 'ar',
      owner_name: 'أمين',
      animal_name: 'بوبي',
      vaccine_name: 'تلقيح سنوي',
      due_date: '2026-11-12',
    },
    templates
  );
  assert.equal(arMsg, 'مرحبا أمين — بوبي (تلقيح سنوي) يوم 2026-11-12');
});
