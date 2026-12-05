import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getStandardTemplateDefaults,
  hasCustomTemplateEdits,
  insertTagAtCursor,
  isMatchingStandardTemplate,
} from './smsTemplateEditor.ts';
import { renderSmsTemplate } from '../../shared/utils/smsTemplate.ts';

test('insertTagAtCursor inserts at cursor position in the middle without appending to end', () => {
  const original = 'Bonjour rappel pour le vaccin.';
  // Place cursor right after "Bonjour" (index 7)
  const res = insertTagAtCursor(original, '{proprietaire}', 7, 7);

  assert.equal(res.nextContent, 'Bonjour {proprietaire} rappel pour le vaccin.');
  assert.equal(res.nextCursorPos, 'Bonjour {proprietaire}'.length);
});

test('insertTagAtCursor handles existing whitespace, punctuation, selection replacement, and consecutive tags', () => {
  // Replace selected text "Fatima" inside "Bonjour Fatima, rappel"
  const replaced = insertTagAtCursor('Bonjour Fatima, rappel', '{proprietaire}', 8, 14);
  assert.equal(replaced.nextContent, 'Bonjour {proprietaire}, rappel');
  assert.equal(replaced.nextCursorPos, 'Bonjour {proprietaire}'.length);

  // Insert at start of text
  const atStart = insertTagAtCursor('rappel vaccin', '{cabinet}', 0, 0);
  assert.equal(atStart.nextContent, '{cabinet} rappel vaccin');
  assert.equal(atStart.nextCursorPos, '{cabinet}'.length);

  // Consecutive insertion right after previous cursor position
  const first = insertTagAtCursor('Bonjour rappel', '{proprietaire}', 8, 8);
  assert.equal(first.nextContent, 'Bonjour {proprietaire} rappel');
  const second = insertTagAtCursor(
    first.nextContent,
    '{animal}',
    first.nextCursorPos,
    first.nextCursorPos
  );
  assert.equal(second.nextContent, 'Bonjour {proprietaire} {animal} rappel');

  // Defaults to end when selection is null/undefined
  const atEnd = insertTagAtCursor('Cabinet My Vet:', '{animal}');
  assert.equal(atEnd.nextContent, 'Cabinet My Vet: {animal}');
});

test('getStandardTemplateDefaults returns FR and AR standard templates with dynamic variables', () => {
  const vacFr = getStandardTemplateDefaults('VACCINATION', 'fr');
  const vacAr = getStandardTemplateDefaults('VACCINATION', 'ar');
  const aptAr = getStandardTemplateDefaults('APPOINTMENT', 'ar');

  const renderedFr = renderSmsTemplate(vacFr.content, {
    ownerName: 'Fatima Mansouri',
    animalName: 'Nina',
    vaccineName: 'CHPPi',
    dueDate: '2026-08-20',
  });
  assert.ok(renderedFr.includes('Fatima Mansouri'));
  assert.ok(renderedFr.includes('Nina'));
  assert.ok(renderedFr.includes('CHPPi'));
  assert.ok(renderedFr.includes('2026-08-20'));

  const renderedAr = renderSmsTemplate(vacAr.content, {
    ownerName: 'كريم بن علي',
    animalName: 'سيمبا',
    vaccineName: 'لقاح داء الكلب',
    dueDate: '2026-09-01',
  });
  assert.ok(renderedAr.includes('كريم بن علي'));
  assert.ok(renderedAr.includes('سيمبا'));
  assert.ok(renderedAr.includes('لقاح داء الكلب'));
  assert.ok(renderedAr.includes('2026-09-01'));
  assert.ok(aptAr.content.includes('{{date}}') && aptAr.content.includes('{{time}}'));
});

test('hasCustomTemplateEdits detects modified and custom templates accurately', () => {
  const stdFr = getStandardTemplateDefaults('VACCINATION', 'fr');

  assert.equal(isMatchingStandardTemplate(stdFr.content, 'VACCINATION', 'fr'), true);

  // Unmodified standard template -> false
  assert.equal(
    hasCustomTemplateEdits({
      title: stdFr.title,
      content: stdFr.content,
      category: 'VACCINATION',
      language: 'fr',
      baseline: {
        title: stdFr.title,
        content: stdFr.content,
        category: 'VACCINATION',
        language: 'fr',
      },
    }),
    false
  );

  // Edited standard template -> true
  assert.equal(
    hasCustomTemplateEdits({
      title: stdFr.title,
      content: `${stdFr.content} Merci!`,
      category: 'VACCINATION',
      language: 'fr',
      baseline: {
        title: stdFr.title,
        content: stdFr.content,
        category: 'VACCINATION',
        language: 'fr',
      },
    }),
    true
  );

  // Saved non-standard template -> true
  assert.equal(
    hasCustomTemplateEdits({
      title: 'Mon modèle personnalisé',
      content: 'Bonjour {proprietaire}, votre animal {animal}.',
      category: 'VACCINATION',
      language: 'fr',
      baseline: {
        title: 'Mon modèle personnalisé',
        content: 'Bonjour {proprietaire}, votre animal {animal}.',
        category: 'VACCINATION',
        language: 'fr',
      },
    }),
    true
  );

  // Fresh unmodified new template draft -> false
  const draftInit = 'Cabinet My Vet: Bonjour {proprietaire}...';
  assert.equal(
    hasCustomTemplateEdits({
      title: 'Nouveau modèle',
      content: draftInit,
      category: 'VACCINATION',
      language: 'fr',
      baseline: null,
      newTemplateInitialContent: draftInit,
    }),
    false
  );
});
