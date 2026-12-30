import {requestRequiresSubCategory} from '../breakdown-sub-category.mjs';
import * as siteAccess from '../region-scope.mjs';
import {requestShiftLabel} from '../request-shift.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {isIdleVehicleRequest} from '../request-idle.mjs';
import { readFileSync } from 'node:fs';
import React from 'react';
import { transformWithOxc } from 'vite';
import * as equipment from '../request-equipment.mjs';
import { recordsForSite } from '../site-location.mjs';
import { indiaWorkflowDateTimeParts } from '../src/workflow-clock.mjs';
import { submitMaintenanceRequest } from '../request-submit.mjs';
import DateInput from '../src/date-input.mjs';
import {createSiteUpdateSafety} from '../src/site-update-safety.mjs';
import {classificationError} from '../repair-classification.mjs';

const source = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const formStart = source.indexOf('function MaintenanceForm(');
const formSource = source.slice(formStart, source.indexOf('\n}\n', formStart) + 3);
const speechSource = source.slice(source.indexOf('const speechLanguages ='), source.indexOf('function readMeterEvidence('));
const { code: formCode } = await transformWithOxc(formSource, 'maintenance-form.jsx', { jsx: { runtime: 'classic' } });
const { code: speechCode } = await transformWithOxc(speechSource, 'speech-complaint.jsx', { jsx: { runtime: 'classic' } });
const closeSource = source.slice(source.indexOf('function MeterReadingFields('), source.indexOf('function RequestEditForm(')) + source.slice(source.indexOf('function CloseRequestForm('), source.indexOf('function VerifyRequestForm('));
const { code: closeCode } = await transformWithOxc(closeSource, 'close-request.jsx', { jsx: { runtime: 'classic' } });
const Null = () => null;
const all = (tree, predicate) => {
  const result = [];
  const visit = node => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!React.isValidElement(node)) return;
    if (predicate(node)) result.push(node);
    visit(node.props.children);
  };
  visit(tree);
  return result;
};
const byType = (tree, type) => all(tree, node => node.type === type)[0];
function harness(code, name, extra = {}) {
  extra = {useMasterRecords: () => [[], null, true, null, null, null, null, () => {}], ...extra};
  const slots = [];
  let cursor = 0;
  const useState = initial => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
    return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  };
  const scope = { serverNow:()=>Date.now(), classificationActive:()=>false, requestRequiresSubCategory, BreakdownSubCategorySelect: Null, AUDIO_MAX_BYTES: 1024 * 1024, compressImageDataUrl: async file => file.data || "data:image/png;base64,dGVzdA==", useRequestShiftData:()=>({shifts:[],loading:false}),requestShiftLabel,isIdleVehicleRequest, ComplaintMediaInputs: () => null, readComplaintMedia: async () => [], React, useState, useRef: value => useState(() => ({ current: value }))[0], useEffect: () => {}, indiaWorkflowDateTimeParts, TranslatedText: ({ text, as: Tag = 'span', fallback = '—', helper = false }) => helper ? null : React.createElement(Tag, null, String(text ?? '').trim() || fallback), ...extra };
  scope.siteUpdateSafety = createSiteUpdateSafety();
  const component = new Function("DateInput", ...Object.keys(scope), `${code}; return ${name};`)(DateInput, ...Object.values(scope));
  return { render(props = {}) { cursor = 0; return component(props); } };
}
const records = [
  { id: 1, group: 'EXCAVATOR', equipmentName: 'Hydraulic excavator', door: 'EX-17', registration: 'MH-01-AA-1010', chassis: 'CH-100', make: 'Komatsu', model: 'PC200-8', currentLocation: 'Sasti OB' },
  { id: 2, group: 'EXCAVATOR', equipmentName: 'Hydraulic excavator', door: 'EX-18', chassis: 'CH-200', make: 'Tata Hitachi', currentLocation: 'Sasti OB' },
  { id: 3, group: 'DOZER', equipmentName: 'Dozer', door: 'DZ-17', chassis: 'CH-300', currentLocation: 'Sasti OB' },
  { id: 4, group: 'EXCAVATOR', equipmentName: 'Hydraulic excavator', door: 'EX-19', chassis: 'CH-400', currentLocation: 'Jayant OB' },
];
test('equipment search handles partial identifiers, unordered terms and metadata within the selected group/site', () => {
  const scoped = equipment.requestEquipmentRecordsForGroup(recordsForSite(records, 'Sasti OB'), 'EXCAVATOR');
  for (const query of ['17', 'ex17', 'mh01aa', '100', 'pc200', 'komatsu 17', '1010 hydraulic']) {
    assert.deepEqual(equipment.requestEquipmentSearchOptions(scoped, query).map(item => item.record.id), [1], query);
  }
  for (const query of ['dozer', 'DZ17', 'Jayant', 'EX19', 'does not exist']) {
    assert.deepEqual(equipment.requestEquipmentSearchOptions(scoped, query), [], query);
  }
  assert.deepEqual(equipment.requestEquipmentSearchOptions(scoped, '').map(item => item.record.id), [1, 2]);
  const duplicateLabel = { ...records[0], id: 5 };
  assert.deepEqual(equipment.requestEquipmentSearchOptions([records[0], duplicateLabel, records[0]], 'EX17').map(item => item.record.id), [1, 5]);
});

test('changing equipment group clears the old vehicle, hidden door and fetched details', async () => {
  const EquipmentCombobox = () => null;
  const alerts = [];
  const app = harness(formCode, 'MaintenanceForm', {
    ...siteAccess, ...equipment, recordsForSite, EquipmentCombobox, Modal: Null, SpeechComplaint: Null,
    Clock: Null, MapPin: Null, ChevronRight: Null, CheckCircle2: Null, RefreshCw: Null, AlertTriangle: Null,
    TIME_24H_PATTERN: '.*', alert: message => alerts.push(message),
  });
  const props = { equipmentRecords: records, equipmentLoaded: true, assignedLocation: 'Sasti OB' };
  let tree = app.render(props);
  const shift=all(tree,node=>node.props['aria-label']==='Shift')[0];
  assert.equal(shift.props.readOnly,true);
  assert.equal(shift.props.onChange,undefined);
  const group = () => all(tree, node => node.props.name === 'equipmentGroup')[0];
  const combo = () => byType(tree, EquipmentCombobox);
  const door = () => all(tree, node => node.props.name === 'door')[0].props.value;
  assert.equal(combo().props.disabled, true);
  group().props.onChange({ target: { value: 'EXCAVATOR' } });
  tree = app.render(props);
  assert.deepEqual(combo().props.records.map(row => row.id), [1, 2]);
  combo().props.onSelect(records[0]);
  tree = app.render(props);
  assert.equal(door(), 'EX-17');
  assert.equal(group().props.value, 'EXCAVATOR');
  combo().props.onSelect(null);
  tree = app.render(props);
  assert.equal(door(), '');
  await byType(tree, 'form').props.onSubmit({ preventDefault() {} });
  assert.match(alerts[0], /Select an equipment/);
  combo().props.onSelect(records[1]);
  tree = app.render(props);
  group().props.onChange({ target: { value: 'DOZER' } });
  tree = app.render(props);
  assert.equal(combo().props.value, '3'); // The only vehicle in this group is selected automatically.
  assert.equal(door(), 'DZ-17');
  group().props.onChange({ target: { value: 'EXCAVATOR' } });
  tree = app.render(props);
  assert.equal(combo().props.value, '');
  assert.equal(door(), '');
  assert.equal(all(tree, node => node.props.value === 'CH-300').length, 0);
});

test('LMV master vehicles are included only for the assigned site regardless of their master group', () => {
  const EquipmentCombobox = () => null;
  const lmv = [
    {id: 101, group: 'PICKUP VAN', door: 'J8', currentLocation: 'Jayant OB'},
    {id: 102, group: 'CAR', door: 'J9', currentLocation: 'Jayant OB'},
    {id: 103, group: 'CAR', door: 'S1', currentLocation: 'Sasti OB'},
  ];
  const app = harness(formCode, 'MaintenanceForm', {
    ...siteAccess, ...equipment, recordsForSite, EquipmentCombobox, Modal: Null, SpeechComplaint: Null,
    Clock: Null, MapPin: Null, ChevronRight: Null, CheckCircle2: Null, RefreshCw: Null, AlertTriangle: Null,
    TIME_24H_PATTERN: '.*',
    useMasterRecords: () => [lmv, null, true, null, null, null, null, () => {}],
  });
  const props = {equipmentRecords: records, equipmentLoaded: true, assignedLocation: 'Jayant OB'};
  let tree = app.render(props);
  all(tree, node => node.props.name === 'equipmentGroup')[0].props.onChange({target: {value: 'LMV'}});
  tree = app.render(props);
  assert.deepEqual(byType(tree, EquipmentCombobox).props.records.map(row => row.id), [101, 102]);
  assert.equal(lmv[0].group, 'PICKUP VAN', 'master records remain unchanged');
});

test('successful creation closes only after save and never opens a blocking success alert', async () => {
  const EquipmentCombobox = () => null;
  const alerts = [];
  let resolveSave, closes = 0;
  const app = harness(formCode, 'MaintenanceForm', {
    ...siteAccess, ...equipment, recordsForSite, EquipmentCombobox, Modal: Null, SpeechComplaint: Null,
    Clock: Null, MapPin: Null, ChevronRight: Null, CheckCircle2: Null, RefreshCw: Null, AlertTriangle: Null,
    TIME_24H_PATTERN: '.*', alert: message => alerts.push(message), submitMaintenanceRequest,
    FormData: class { constructor(values) {this.values = values;} get(key) {return this.values[key] ?? '';} },
  });
  const props = {equipmentRecords: records, equipmentLoaded: true, assignedLocation: 'Sasti OB', close() {closes++;}, onSubmit: () => new Promise(resolve => {resolveSave = resolve;})};
  let tree = app.render(props);
  all(tree, node => node.props.name === 'equipmentGroup')[0].props.onChange({target: {value: 'EXCAVATOR'}});
  tree = app.render(props);
  byType(tree, EquipmentCombobox).props.onSelect(records[0]);
  tree = app.render(props);
  const event = {preventDefault() {}, currentTarget: {door: 'EX-17', category: 'Breakdown', complaint: 'QA repair', date: '2026-09-09', time: '10:00:00'}};
  const pending = byType(tree, 'form').props.onSubmit(event);
  assert.equal(closes, 0);
  assert.deepEqual(alerts, []);
  resolveSave({ref: 'REQ-SAVED'}); await pending;
  assert.equal(closes, 1);
  assert.deepEqual(alerts, []);
  tree = app.render({...props, onSubmit: async () => {throw new Error('Save failed.');}});
  await byType(tree, 'form').props.onSubmit(event);
  assert.equal(closes, 1, 'failure keeps the form open');
  assert.deepEqual(alerts, ['Save failed.']);
});

test('the create request form submits the selected breakdown sub-category', async () => {
  const EquipmentCombobox = () => null;
  const saved = [];
  const app = harness(formCode, 'MaintenanceForm', {
    ...siteAccess, ...equipment, recordsForSite, EquipmentCombobox, Modal: Null, SpeechComplaint: Null,
    Clock: Null, MapPin: Null, ChevronRight: Null, CheckCircle2: Null, RefreshCw: Null, AlertTriangle: Null,
    TIME_24H_PATTERN: '.*', alert: () => {}, submitMaintenanceRequest,
    FormData: class { constructor(values) {this.values = values;} get(key) {return this.values[key] ?? '';} },
  });
  const repairTypeRecords = [{id: 1, repairType: 'WGM'}, {id: 2, repairType: 'Breakdown'}, {id: 3, repairType: 'Accidental'}];
  const props = {equipmentRecords: records, equipmentLoaded: true, repairTypeRecords, repairTypesLoaded: true, assignedLocation: 'Sasti OB', close() {}, onSubmit: async (request) => { saved.push(request); return {ref: 'REQ-SAVED'}; }};
  let tree = app.render(props);
  assert.equal(all(tree, node => node.props.name === 'subCategory').length, 0, 'the dropdown is rendered by the dedicated component');
  all(tree, node => node.props.name === 'equipmentGroup')[0].props.onChange({target: {value: 'EXCAVATOR'}});
  tree = app.render(props);
  byType(tree, EquipmentCombobox).props.onSelect(records[0]);
  tree = app.render(props);
  await byType(tree, 'form').props.onSubmit({preventDefault() {}, currentTarget: {door: 'EX-17', category: 'Breakdown', subCategory: 'Tyre puncture', complaint: 'Front tyre flat', date: '2026-09-18', time: '10:00:00'}});
  assert.equal(saved.length, 1);
  assert.equal(saved[0].category, 'Breakdown');
  assert.equal(saved[0].subCategory, 'Tyre puncture');
});

function speechHarness({ supported = true, permission } = {}) {
  let recognition, microphoneRequests = 0;
  const timers = new Map();
  class Speech {
    constructor() { recognition = this; }
    start() { this.onstart(); }
    stop() { this.onend(); }
  }
  class Recorder {
    static isTypeSupported() { return true; }
    constructor() { this.mimeType = 'audio/mp4'; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: new Blob(['test recorded audio']) });
      this.onstop();
    }
  }
  class Reader { readAsDataURL() { this.result = 'data:audio/mp4;base64,dGVzdA=='; this.onload(); } }
  const app = harness(speechCode, 'EnhancedSpeechComplaint', {
    Mic: Null, Square: Null, Blob, FileReader: Reader, MediaRecorder: Recorder,
    window: { SpeechRecognition: supported ? Speech : undefined, MediaRecorder: Recorder },
    navigator: { mediaDevices: { getUserMedia: () => { microphoneRequests++; return permission || Promise.resolve({ getTracks: () => [{ stop() {} }] }); } } },
    setTimeout: callback => { const id = Symbol(); timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    fetch: () => { throw new Error('Speech must not be translated into a different language.'); },
  });
  return { ...app, get recognition() { return recognition; }, get microphoneRequests() { return microphoneRequests; } };
}

const speechPurposes = [
  { label: 'Reason / complaint *', name: 'complaint', audioName: 'complaintAudio' },
  { label: 'Things done in maintenance *', name: 'maintenanceWork', audioName: 'maintenanceAudio' },
  { label: 'Description', name: 'message', audioName: 'messageAudio', required: false },
  { label: 'Resolution message', name: 'resolutionMessage', audioName: 'resolutionAudio', required: false },
];
for (const props of speechPurposes) for (const [lang, transcript] of [
  ['hi-IN', 'इंजन में तेल का रिसाव नहीं है। ब्रेक काम नहीं कर रहे हैं और टायर पंक्चर है।'],
  ['en-IN', 'The engine is not leaking. The brake is broken and the tyre is punctured.'],
]) test(`${props.name} retains the full ${lang} speech and audio, including negation and multiple faults`, async () => {
  const app = speechHarness();
  let tree = app.render(props);
  byType(tree, 'select').props.onChange({ target: { value: lang } });
  tree = app.render(props);
  await byType(tree, 'button').props.onClick();
  tree = app.render(props);
  assert.equal(app.recognition.lang, lang);
  assert.equal(byType(tree, 'select').props.disabled, true);
  const result = [{ transcript }];
  result.isFinal = true;
  app.recognition.onresult({ resultIndex: 0, results: [result] });
  byType(tree, 'button').props.onClick();
  tree = app.render(props);
  assert.equal(byType(tree, 'textarea').props.name, props.name);
  assert.equal(byType(tree, 'input').props.name, props.audioName);
  assert.equal(byType(tree, 'textarea').props.value, transcript);
  assert.equal(byType(tree, 'textarea').props.lang, lang);
  assert.equal(byType(tree, 'select').props.disabled, false);
  assert.equal(byType(tree, 'input').props.value, 'data:audio/mp4;base64,dGVzdA==');
  assert.ok(byType(tree, 'audio'));
});

for (const props of speechPurposes) test(`${props.name} writes interim speech immediately and retains it after Stop`, async () => {
  const app = speechHarness();
  await byType(app.render(props), 'button').props.onClick();
  const interim = [{ transcript: 'ब्रेक काम नहीं कर रहा है' }];
  interim.isFinal = false;
  app.recognition.onresult({ resultIndex: 0, results: [interim] });
  assert.equal(byType(app.render(props), 'textarea').props.value, interim[0].transcript);
  app.recognition.onresult({ resultIndex: 0, results: [] });
  byType(app.render(props), 'button').props.onClick();
  const tree = app.render(props);
  assert.equal(byType(tree, 'textarea').props.value, interim[0].transcript);
  assert.ok(byType(tree, 'audio'));
});

test('revised cumulative results replace earlier words without duplicating finalized speech or existing text', async () => {
  const app = speechHarness();
  const props = { initialText: 'Existing note.' };
  await byType(app.render(props), 'button').props.onClick();
  const result = (transcript, isFinal) => Object.assign([{ transcript }], { isFinal });
  const first = result('Brake failed.', true);
  app.recognition.onresult({ resultIndex: 0, results: [first, result('Oil', false)] });
  app.recognition.onresult({ resultIndex: 1, results: [first, result('Oil is not leaking.', true)] });
  app.recognition.onresult({ resultIndex: 0, results: [first, result('Oil is not leaking.', true)] });
  byType(app.render(props), 'button').props.onClick();
  assert.equal(byType(app.render(props), 'textarea').props.value, 'Existing note. Brake failed. Oil is not leaking.');
});

test('recognition error retains recognized words and the recorded audio', async () => {
  const app = speechHarness();
  await byType(app.render(), 'button').props.onClick();
  const partial = Object.assign([{ transcript: 'The engine will not start.' }], { isFinal: false });
  const recognition = app.recognition;
  recognition.onresult({ resultIndex: 0, results: [partial] });
  recognition.onerror({ error: 'network' });
  recognition.onend();
  const tree = app.render();
  assert.equal(byType(tree, 'textarea').props.value, partial[0].transcript);
  assert.ok(byType(tree, 'audio'));
});

test('every speech-enabled form uses the same selected-language implementation', () => {
  assert.equal((source.match(/new Speech\(/g) || []).length, 1);
  assert.match(source, /const SpeechComplaint = EnhancedSpeechComplaint;/);
  for (const audioName of ['maintenanceAudio', 'messageAudio', 'resolutionAudio']) {
    assert.match(source, new RegExp(`<EnhancedSpeechComplaint[^>]*audioName="${audioName}"`));
  }
  assert.doesNotMatch(speechSource, /mymemory|langpair|normalizeComplaint|clear English|simple English/);
});

test('language selection is locked while microphone permission is pending and duplicate clicks start only one recording', async () => {
  let allow;
  const permission = new Promise(resolve => { allow = resolve; });
  const app = speechHarness({ permission });
  const start = byType(app.render(), 'button').props.onClick;
  const pending = start();
  await start();
  assert.equal(byType(app.render(), 'select').props.disabled, true);
  assert.equal(app.microphoneRequests, 1);
  allow({ getTracks: () => [{ stop() {} }] });
  await pending;
  app.recognition.stop();
});

test('audio-only browsers still save the recording and keep user-entered text', async () => {
  const app = speechHarness({ supported: false });
  let tree = app.render();
  byType(tree, 'textarea').props.onChange({ target: { value: 'ब्रेक काम नहीं कर रहा है।' } });
  tree = app.render();
  await byType(tree, 'button').props.onClick();
  tree = app.render();
  byType(tree, 'button').props.onClick();
  tree = app.render();
  assert.equal(byType(tree, 'textarea').props.value, 'ब्रेक काम नहीं कर रहा है।');
  assert.ok(byType(tree, 'audio'));
});

test('Hindi audio-only fallback does not insert English into a required field', async () => {
  const app = speechHarness({ supported: false });
  await byType(app.render(), 'button').props.onClick();
  byType(app.render(), 'button').props.onClick();
  assert.equal(byType(app.render(), 'textarea').props.value, 'विवरण संलग्न ऑडियो में रिकॉर्ड किया गया है।');
});

const textContent = node => Array.isArray(node) ? node.map(textContent).join('') : React.isValidElement(node) ? textContent(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
function closeHarness(request = {}, extraProps = {}, scopeOverrides = {}) {
  const saved = [], alerts = [];
  const app = harness(closeCode, 'CloseRequestForm', {
    ...equipment,
    useMemo: fn => fn(), useMasterRecords: () => [[]], Modal: Null, MeterFileCell: Null, EnhancedSpeechComplaint: Null, ChevronRight: Null,
    requestStartParts: () => ({ date: '2026-09-08', time: '18:00:00' }), requestMeterTypeForRequest: () => 'KMR',
    delayedReasonRequired: () => false, normalizeEquipmentGroup: value => value,
    TIME_24H_PATTERN: '.*', alert: value => alerts.push(value),
    FormData: class { constructor(values) { this.values = values; } get(key) { return this.values[key] || ''; } },
    ...scopeOverrides,
  });
  return {
    saved, alerts,
    render() { return app.render({ request: { oemResponsibility: 'OEM', ref: 'REQ-IDLE-TEST', status: 'In progress', ...request }, close() {}, onSave: value => saved.push(value), ...extraProps }); },
    async submit(tree) {
      all(tree, node => node.type === 'button' && /^Close request/.test(textContent(node)))[0]?.props.onClick();
      await byType(tree, 'form').props.onSubmit({ preventDefault() {}, currentTarget: { maintenanceWork: 'Repair completed', closingDate: '2026-09-08', closingTime: '18:00:00' } });
    },
  };
}
const field = (tree, name) => all(tree, node => node.props.name === name)[0];
const idleRadio = (tree, value) => all(tree, node => node.props.name === 'idealChoice' && node.props.value === value)[0];

for (const reason of ['No driver', 'No work']) test(`Idle reason ${reason} stays visible through toggles and is submitted only for Idle`, async () => {
  const app = closeHarness();
  let tree = app.render();
  assert.equal(idleRadio(tree, 'no'),undefined,'Idle is offered only after On road');
  await app.submit(tree);
  assert.equal(app.saved.length,0);
  tree=app.render();
  assert.equal(idleRadio(tree, 'no').props.checked, true);
  idleRadio(tree, 'yes').props.onChange();
  tree = app.render();
  await app.submit(tree);
  assert.equal(app.saved.length, 0);
  tree = app.render();
  assert.match(textContent(all(tree, node => node.props.role === 'alert')[0]), /Choose an Idle reason/);
  assert.deepEqual(app.alerts, [], 'validation must remain in the form instead of opening a native alert');
  field(tree, 'idleReason').props.onChange({ target: { value: reason } });
  tree = app.render();
  assert.equal(field(tree, 'idleReason').props.value, reason);
  assert.ok(textContent(tree).includes(`Selected idle reason: ${reason}`));
  assert.equal(field(tree, 'status').props.value, 'Closed');
  await app.submit(tree);
  assert.equal(app.saved[0].status, 'Closed');
  assert.equal(app.saved[0].ideal,true);
  assert.equal(app.saved[0].idleReason, reason);
  idleRadio(tree, 'no').props.onChange();
  tree = app.render();
  assert.equal(field(tree, 'idleReason'), undefined);
  assert.equal(field(tree, 'status').props.disabled, false);
  assert.equal(field(tree, 'status').props.value, 'Closed');
  await app.submit(tree);
  assert.equal(app.saved[1].status, 'Closed');
  assert.equal(app.saved[1].idleReason, '');
  idleRadio(tree, 'yes').props.onChange();
  tree = app.render();
  assert.equal(field(tree, 'idleReason').props.value, reason);
  assert.ok(textContent(tree).includes(`Selected idle reason: ${reason}`));
});

test('an existing Idle record initializes both its radio choice and saved reason', async () => {
  const app = closeHarness({ status: 'Idle', idleReason: 'No work' });
  await app.submit(app.render());
  const tree=app.render();
  assert.equal(idleRadio(tree, 'yes').props.checked, true);
  assert.equal(field(tree, 'idleReason').props.value, 'No work');
  assert.ok(textContent(tree).includes('Selected idle reason: No work'));
});

test('Running BD returns the vehicle to MIS without closing or asking for Idle',async()=>{
 const app=closeHarness();let tree=app.render();
 field(tree,'status').props.onChange({target:{value:'Running BD'}});tree=app.render();
 await app.submit(tree);
 assert.equal(app.saved.length,1);
 assert.equal(app.saved[0].status,'Running BD');
 assert.equal(app.saved[0].ideal,false);
 assert.equal(idleRadio(app.render(),'yes'),undefined);
});


for(const category of ['WGM','Schedule Service','Scheduled Service','Scheduled'])test(category+': Maintenance add-on prompt excludes the original repair type and saves with closure',async()=>{
  const app=closeHarness({category,door:'D17',site:'Mine'}, {allowAddon:true,repairTypesLoaded:true,repairTypeRecords:[{repairType:'WGM'},{repairType:'Schedule Service'},{repairType:'Scheduled Service'},{repairType:'Engine'}]});
  await app.submit(app.render());
  let tree=app.render();
  assert.match(textContent(tree),/Create another maintenance request for this vehicle/);
  assert.equal(app.saved.length,0);
  const button=(label)=>all(tree,node=>node.type==='button' && textContent(node)===label)[0];
  button('Yes — add-on request').props.onClick();tree=app.render();
  const select=all(tree,node=>node.type==='select' && node.props.name==='category')[0];
  const options=all(select,node=>node.type==='option').map(node=>node.props.value);
  const key=value=>String(value).replace(/[^a-z]/gi,'').toLowerCase().replace('scheduledservice','scheduleservice');
  assert.ok(!options.some(value=>key(value)===key(category)));
  assert.ok(options.includes('Engine'));
  select.props.onChange({target:{value:'Engine'}});tree=app.render();
  const forms=all(tree,node=>node.type==='form');
  await forms.at(-1).props.onSubmit({preventDefault(){},stopPropagation(){},currentTarget:{category:'Engine',subCategory:'Water Pump',complaint:'Coolant leak'}});
  await app.submit(app.render());
  assert.equal(app.saved.length,1);assert.equal(app.saved[0].addonRequest.category,'Engine');assert.equal(app.saved[0].addonRequest.complaint,'Coolant leak');assert.equal(app.saved[0].ideal,false);
});
for(const repairType of ['Scheduled','WGM'])test(`${repairType}: classified closure offers and saves an add-on without legacy master options`,async()=>{
  const app=closeHarness({category:'Legacy label',classification:{version:1,repairType}}, {allowAddon:true,repairTypesLoaded:false,repairTypeRecords:[]}, {
    classificationActive:()=>true,classificationError,RepairClassificationFields:Null,
    classificationFromForm:form=>Object.fromEntries(['repairType','breakdownCategory','breakdownSubCategory'].map(key=>[key,form.get(key)])),
  });
  await app.submit(app.render());let tree=app.render();
  assert.equal(app.saved.length,0);
  all(tree,node=>node.type==='button'&&textContent(node)==='Yes — add-on request')[0].props.onClick();tree=app.render();
  assert.equal(all(tree,node=>node.type==='button'&&textContent(node)==='Create add-on and close request')[0].props.disabled,false);
  await all(tree,node=>node.type==='form').at(-1).props.onSubmit({preventDefault(){},stopPropagation(){},currentTarget:{repairType:'Breakdown',breakdownCategory:'DRIVELINE/AGGREGATE',breakdownSubCategory:'Engine',complaint:'Additional work identified'}});
  await app.submit(app.render());
  assert.equal(app.saved.length,1);
  assert.equal(app.saved[0].addonRequest.classification.repairType,'Breakdown');
  assert.equal(app.saved[0].addonRequest.category,'DRIVELINE/AGGREGATE');
  assert.equal(app.saved[0].ideal,false);
});

test('cancelling an add-on keeps the original unsaved; No retains the normal Idle decision',async()=>{
  const app=closeHarness({category:'WGM'},{allowAddon:true});await app.submit(app.render());let tree=app.render();
  all(tree,node=>node.type==='button'&&textContent(node)==='Yes — add-on request')[0].props.onClick();tree=app.render();
  all(tree,node=>node.type==='button'&&textContent(node)==='Cancel add-on')[0].props.onClick();
  assert.equal(app.saved.length,0);await app.submit(app.render());tree=app.render();
  all(tree,node=>node.type==='button'&&textContent(node)==='No — close normally')[0].props.onClick();
  await app.submit(app.render());tree=app.render();assert.match(textContent(tree),/Choose whether the vehicle should now be Idle/);assert.equal(app.saved.length,0);
});
test('other repairs and users keep the existing closing flow',async()=>{
  for(const [category,allowAddon] of [['Engine',true],['WGM',false]]){
    const app=closeHarness({category},{allowAddon});await app.submit(app.render());const tree=app.render();
    assert.doesNotMatch(textContent(tree),/Do you want to create an add-on/);assert.match(textContent(tree),/Choose whether the vehicle should now be Idle/);
  }
});

test('failed combined save retains the add-on draft and leaves the original unsaved',async()=>{
  const app=closeHarness({category:'WGM'}, {allowAddon:true,repairTypesLoaded:true,repairTypeRecords:[{repairType:'Engine'}],onSave:async()=>{throw Error('Save failed; retry');}});
  await app.submit(app.render());let tree=app.render();
  all(tree,node=>node.type==='button'&&textContent(node)==='Yes — add-on request')[0].props.onClick();tree=app.render();
  all(tree,node=>node.type==='select'&&node.props.name==='category')[0].props.onChange({target:{value:'Engine'}});tree=app.render();
  await all(tree,node=>node.type==='form').at(-1).props.onSubmit({preventDefault(){},stopPropagation(){},currentTarget:{category:'Engine',subCategory:'Water Pump',complaint:'Coolant leak'}});
  await app.submit(app.render());tree=app.render();
  assert.match(textContent(tree),/Save failed; retry/);assert.equal(app.saved.length,0);
  assert.equal(all(tree,node=>node.type==='textarea'&&node.props.name==='complaint')[0].props.defaultValue,'Coolant leak');
});

for(const [original,next,category,subCategory] of [['Scheduled','WGM','WGM','WGM'],['WGM','Scheduled','SCHEDULED SERVICE','HOUR SERVICE 250']])test(original+' closure offers and saves '+next+' follow-up',async()=>{
  const Fields=()=>null;
  const app=closeHarness({category:original==='Scheduled'?'SCHEDULED SERVICE':'WGM',classification:{version:1,repairType:original}}, {allowAddon:true}, {
    classificationActive:()=>true,classificationError,RepairClassificationFields:Fields,
    classificationFromForm:form=>Object.fromEntries(['repairType','breakdownCategory','breakdownSubCategory'].map(key=>[key,form.get(key)])),
  });
  await app.submit(app.render());let tree=app.render();
  all(tree,node=>node.type==='button'&&textContent(node)==='Yes — add-on request')[0].props.onClick();tree=app.render();
  const shortcut=all(tree,node=>node.type==='button'&&textContent(node)===(next==='Scheduled'?'Scheduled Service':'WGM'))[0];
  assert.ok(shortcut);shortcut.props.onClick();tree=app.render();
  assert.equal(all(tree,node=>node.type===Fields).at(-1).props.initial.repairType,next);
  await all(tree,node=>node.type==='form').at(-1).props.onSubmit({preventDefault(){},stopPropagation(){},currentTarget:{repairType:next,breakdownCategory:category,breakdownSubCategory:subCategory,complaint:'Follow-up work'}});
  await app.submit(app.render());
  assert.equal(app.saved.length,1);assert.equal(app.saved[0].addonRequest.classification.repairType,next);assert.equal(app.saved[0].ideal,false);
});
