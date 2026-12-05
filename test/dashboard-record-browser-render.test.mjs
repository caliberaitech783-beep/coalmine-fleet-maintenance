import {requestCategoryLabel} from '../repair-classification.mjs';
import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {transformWithOxc} from "vite";
import * as model from "../src/dashboard-drilldown-model.mjs";
import {REGION_DATA} from "../region-scope.mjs";
import {calculateBreakdownMinutes, formatBreakdownDaysHours} from "../breakdown-duration.mjs";
import {requestStatusSortRank} from "../src/request-status.mjs";
import {filterRecordsByDate} from "../src/record-date-range.mjs";
import {formatDisplayDateTime} from "../date-time-format.mjs";
import {tableModel, dateColumnsFirst, tableExportModel} from "../src/table-actions-model.mjs";
import {createRowSearchIndex} from "../src/indexed-smart-search.mjs";

const source = readFileSync(new URL("../src/dashboard-record-browser.jsx", import.meta.url), "utf8")
  .replace(/^import .*;\r?\n/gm, "").replace("export default function", "function");
const {code} = await transformWithOxc(source, "record-browser.jsx", {jsx: {runtime: "classic"}});
const descendants = (node, test) => Array.isArray(node) ? node.flatMap((child) => descendants(child, test))
  : React.isValidElement(node) ? [...(test(node) ? [node] : []), ...descendants(node.props.children, test)] : [];

test('main and BD drilldown tables and exports show the category edited in Maintenance over its old snapshot',()=>{
 const bindings={requestCategoryLabel,BreakdownReasonHistory:({reason})=>reason||'—',React,...model,matchesSmartSearch,calculateBreakdownMinutes,formatBreakdownDaysHours,requestStatusSortRank,filterRecordsByDate,
  useEffect:React.useEffect,useId:React.useId,useRef:React.useRef,useState:React.useState,useMemo:React.useMemo,useDeferredValue:React.useDeferredValue,createRowSearchIndex,
  ChevronLeft:()=>null,ChevronRight:()=>null,RotateCcw:()=>null,Eye:()=>null};
 const Browser=new Function(...Object.keys(bindings),`${code}; return DashboardRecordBrowser;`)(...Object.values(bindings));
 const row={id:'edited',requestReference:'REQ-1795409435535',door:'V342 -2353856',currentLocation:'Jayant OC',category:'Vehicle',requestStatus:'Accepted',requestStart:'2026-11-23 10:17:56',repairCategory:'SUPER STRUCTURE',breakdownCategory:'OTHER'};
 const request={ref:row.requestReference,createdAt:'2026-11-23 10:21:06',category:'SUPER STRUCTURE',classification:{version:1,repairType:'Breakdown',breakdownCategory:'OTHER',breakdownSubCategory:'custom'}};
 for(const bdBalanceColumns of [false,true]){
  let table;
  const html=renderToStaticMarkup(React.createElement(Browser,{rows:[row],classificationRequests:[request],regions:REGION_DATA,rowsAreScoped:true,showBreakdownCategory:true,bdBalanceColumns,requestRecords:!bdBalanceColumns,
   Status:({children})=>children,formatDate:formatDisplayDateTime,ActionsTable:props=>{table=props;return React.createElement('table',null,props.children);}}));
  assert.match(html,/<td>SUPER STRUCTURE<\/td>/);
  assert.doesNotMatch(html,/<td>OTHER<\/td>/);
  const columns=tableModel(table.children).columns;
  const rows=descendants(descendants(table.children,node=>node.type==='tbody'),node=>node.type==='tr');
  const exported=tableExportModel(rows,columns,columns.map(column=>column.key));
  const category=exported.columns.find(column=>column.label==='Breakdown Category');
  assert.equal(category.value(exported.rows[0]),'SUPER STRUCTURE');
  assert.equal(exported.rows.length,1);
 }
});

test('LMV report category override changes only displayed labels and preserves ordinary reports', () => {
  const bindings = {requestCategoryLabel,BreakdownReasonHistory: () => null,React,...model,matchesSmartSearch,calculateBreakdownMinutes,formatBreakdownDaysHours,requestStatusSortRank,filterRecordsByDate,
    useEffect:React.useEffect,useId:React.useId,useRef:React.useRef,useState:initial=>React.useState(initial && typeof initial==='object' && 'region' in initial ? {...initial,category:'Unclassified'} : initial),
    useMemo:React.useMemo,useDeferredValue:React.useDeferredValue,createRowSearchIndex,ChevronLeft:()=>null,ChevronRight:()=>null,RotateCcw:()=>null,Eye:()=>null};
  const Browser=new Function(...Object.keys(bindings),`${code}; return DashboardRecordBrowser;`)(...Object.values(bindings));
  const row={id:'lmv-label',door:'LMV-1',group:'BOLERO',currentLocation:'Sasti OC',requestStatus:'On road'};
  const props={rows:[row],regions:REGION_DATA,rowsAreScoped:true,initialRegion:'WCL',initialSite:'Sasti OC',Status:({children})=>children,formatDate:()=> '—',ActionsTable:({children})=>React.createElement('table',null,children)};
  const ordinary=renderToStaticMarkup(React.createElement(Browser,props));
  const lmv=renderToStaticMarkup(React.createElement(Browser,{...props,categoryLabels:{Unclassified:'LMV'}}));
  assert.match(ordinary,/>Unclassified<\/span>/);
  assert.doesNotMatch(lmv,/Unclassified/);
  assert.match(lmv,/>LMV<\/span>/);
  assert.match(lmv,/Sasti OC · LMV/);
  assert.match(lmv,/>LMV<\/td>/);
  assert.equal(model.equipmentCategoryLabel(row),'Unclassified');
});

test("BD Balance places location, reasons and meter readings beside their requested columns", () => {
  const bindings = {requestCategoryLabel,BreakdownReasonHistory: ({reason}) => reason || "—",React, ...model, matchesSmartSearch, calculateBreakdownMinutes, formatBreakdownDaysHours, requestStatusSortRank, filterRecordsByDate,
    useEffect: React.useEffect, useId: React.useId, useRef: React.useRef, useState: React.useState,
    useMemo: React.useMemo, useDeferredValue: React.useDeferredValue, createRowSearchIndex,
    ChevronLeft: () => null, ChevronRight: () => null, RotateCcw: () => null, Eye: () => null};
  const Browser = new Function(...Object.keys(bindings), `${code}; return DashboardRecordBrowser;`)(...Object.values(bindings));
  const row = {id: "bd-1", requestReference: "REQ-BD-1", currentLocation: "Sasti OB", category: "Vehicle", requestStatus: "Open", requestStart: "2026-09-10 10:00:00", requestExpectedCompletion: "2026-09-10 18:00:00", model: "Test model", hmr: 0, kmr: 1234, repairCategory: "Breakdown", breakdownCategory: "BRAKING SYSTEM", breakdownReason: "Brake repair"};
  const classificationRequests = [{ref: "REQ-BD-1", classification: {version: 1, repairType: "Accidental", breakdownCategory: "BRAKING SYSTEM", breakdownSubCategory: "Brake drum"}}];
  const html = renderToStaticMarkup(React.createElement(Browser, {rows: [row], classificationRequests, regions: REGION_DATA, rowsAreScoped: true, bdBalanceColumns: true, showBreakdownCategory:true,
    Status: ({children}) => children, formatDate: formatDisplayDateTime, ActionsTable: ({children}) => React.createElement("table", null, children)}));
  assert.match(html, /<th>Days of BD<\/th><th>Current location<\/th>/);
  assert.match(html, /<th[^>]*>Started<\/th><th>ETC<\/th>/);
  assert.match(html, /10-09-26 10:00:00 AM<\/td><td[^>]*>10-09-26 06:00:00 PM<\/td>/);
  assert.match(html, /<th>Equipment category<\/th><th>Breakdown Category<\/th><th>Reason of BD<\/th><th>Repair type<\/th><th>Breakdown sub-category<\/th>/);
  assert.match(html, /<th>Model<\/th><th>Opening HMR<\/th><th>Opening KMR<\/th>/);
  assert.match(html, /<td>Test model<\/td><td>0<\/td><td>1234<\/td>/);
  assert.match(html, /Brake repair/);
  assert.match(html, /<td>BRAKING SYSTEM<\/td>/);
  assert.match(html, /<td>Accidental<\/td><td>Brake drum<\/td>/);
  const legacyHtml=renderToStaticMarkup(React.createElement(Browser,{rows:[{...row,requestReference:"REQ-OLD",subCategory:"Legacy brake item"}],regions:REGION_DATA,rowsAreScoped:true,bdBalanceColumns:true,Status:({children})=>children,formatDate:formatDisplayDateTime,ActionsTable:({children})=>React.createElement("table",null,children)}));
  assert.match(legacyHtml,/<th>Type of BD<\/th>/);
  assert.match(legacyHtml,/<td>Breakdown<\/td>/);
  assert.match(legacyHtml,/<td>Breakdown<\/td><td>Legacy brake item<\/td>/);
});

test("each lifecycle metric supplies only its relevant timestamp columns to the table, print and exports", () => {
  const bindings = {requestCategoryLabel,BreakdownReasonHistory: ({reason}) => reason || "—",React, ...model, matchesSmartSearch, calculateBreakdownMinutes, formatBreakdownDaysHours, requestStatusSortRank, filterRecordsByDate,
    useEffect: React.useEffect, useId: React.useId, useRef: React.useRef, useState: React.useState,
    useMemo: React.useMemo, useDeferredValue: React.useDeferredValue, createRowSearchIndex,
    ChevronLeft: () => null, ChevronRight: () => null, RotateCcw: () => null, Eye: () => null};
  const Browser = new Function(...Object.keys(bindings), `${code}; return DashboardRecordBrowser;`)(...Object.values(bindings));
  const timingColumns = ["Closed", "MIS verified at", "First trip time"];
  const row = {id: "case-1", requestReference: "JOB-1", requestSite: "Sasti OB", category: "Vehicle", requestStatus: "Closed", repairType: "Accidental", subCategory: "Structural Damage",
    requestStart: "2026-09-10 10:00:00", requestExpectedCompletion: "2026-09-10 18:00:00", requestClosed: "2026-09-10 11:00:00", requestVerified: "2026-09-10 12:00:00", requestFirstTrip: "2026-09-10 11:30:00"};
  for (const [title, event, expected] of [
    ["Production Request", "production", ["Closed"]], ["Closed", "closed", ["Closed"]],
    ["Verified", "verified", timingColumns], ["Idle Vehicles", "idle", []],
    ["Open in Maint", "opened", []], ["Open in MIS", "closed", ["Closed"]],
    ["All lifecycle requests", "all", timingColumns],
  ]) {
    let table;
    const props = {rows: [{...row, idleReason: "No driver", maintenanceWork: "Engine repaired and tested"}], regions: REGION_DATA, rowsAreScoped: true, requestRecords: true, lifecycleRecords: true, lifecycleEvent: event, title,
      Status: ({children}) => children, formatDate: formatDisplayDateTime,
      ActionsTable: received => {table = received; return React.createElement("table", null, received.children);}};
    const html = renderToStaticMarkup(React.createElement(Browser, props));
    // Idle-card rows show vehicle state without changing maintenance closure elsewhere.
    assert.ok(html.includes(`>${event === "idle" ? "Idle" : "Closed"}</td>`));
    assert.equal(row.requestStatus, "Closed");
    const columns = dateColumnsFirst(tableModel(table.children).columns);
    assert.deepEqual(columns.filter(column => timingColumns.includes(column.label)).map(column => column.label), expected, title);
    assert.deepEqual(columns.slice(0, 3 + expected.length).map(column => column.label), ["Status", "Started", "ETC", ...expected], title);
    const dataRows = descendants(descendants(table.children, node => node.type === "tbody"), node => node.type === "tr");
    const exported = tableExportModel(dataRows, columns, columns.map(column => column.key));
    assert.equal(exported.rows.length, 1, title);
    assert.equal(table.printTitle, table.exportTitle, title);
    assert.ok(columns.some(column => column.label === "Repair type"), title);
    assert.ok(columns.some(column => column.label === "Breakdown sub-category"), title);
    assert.equal(exported.columns.find(column => column.label === "Repair type").value(exported.rows[0]), "Accidental", title);
    assert.equal(exported.columns.find(column => column.label === "Breakdown sub-category").value(exported.rows[0]), "Structural Damage", title);
    assert.doesNotMatch(html, /1 of 1 records/); // The shared toolbar owns the only count.
    assert.equal(table.toolbarPortal, true);
    assert.equal(descendants(dataRows[0], node => node.type === "td").length, 18 + expected.length + (expected.includes("Closed") ? 2 : 0) + (event === "idle" ? 3 : 0) + (event === "production" ? 1 : 0), title);
    assert.equal(columns.some(column => column.label === "Work completion action taken"), event === "production", title);
    if (event === "production") assert.equal(exported.columns.find(column => column.label === "Work completion action taken").value(exported.rows[0]), "Engine repaired and tested");
    // Every lifecycle list shows opening meter readings; lists with a Closed column add the closing readings.
    assert.equal(columns.some(column => column.label === "Closing HMR"), expected.includes("Closed"), title);
    assert.ok(columns.some(column => column.label === "Opening KMR"), title);
    if (event === "idle") {
      assert.equal(columns[3].label, "Idle Vehicle Date");
      assert.equal(columns[columns.findIndex(column => column.label === "BD reason") + 1].label, "Idle reason");
      assert.equal(exported.columns.find(column => column.label === "Idle reason").value(exported.rows[0]), "No driver");
      assert.ok(html.includes("Not recorded"));
    }
    for (const column of timingColumns.filter(label => !expected.includes(label))) assert.ok(!html.includes(`<th>${column}</th>`), `${title}: ${column}`);
    if (expected.includes("Closed")) assert.equal(exported.columns.find(column => column.label === "Closed").value(exported.rows[0]), "10-09-26 11:00:00 AM", title);
    const empty = renderToStaticMarkup(React.createElement(Browser, {...props, rows: []}));
    assert.ok(empty.includes(`colSpan="${18 + expected.length + (expected.includes("Closed") ? 2 : 0) + (event === "idle" ? 3 : 0) + (event === "production" ? 1 : 0)}"`), `${title}: empty table alignment`);
  }
});

test("BD Out closing times, table order, counts and exports stay consistent through region filtering and reset", () => {
  const slots = [];
  let cursor = 0;
  const bindings = {requestCategoryLabel,BreakdownReasonHistory: ({reason}) => reason || "—",React, ...model, matchesSmartSearch, calculateBreakdownMinutes, formatBreakdownDaysHours, requestStatusSortRank, filterRecordsByDate, useEffect() {}, useId: () => "test-records", useRef: () => ({current: null}),
    useMemo: fn => fn(), useDeferredValue: value => value, createRowSearchIndex,
    useState(initial) {const slot = cursor++; if (!(slot in slots)) slots[slot] = typeof initial === "function" ? initial() : initial; return [slots[slot], (next) => {slots[slot] = typeof next === "function" ? next(slots[slot]) : next;}];},
    ChevronLeft: () => null, ChevronRight: () => null, RotateCcw: () => null, Eye: () => null};
  const Component = new Function(...Object.keys(bindings), `${code}; return DashboardRecordBrowser;`)(...Object.values(bindings));
  const rows = Array.from({length: 475}, (_, id) => ({id: `R-${id}`, requestReference: `JOB-${id}`, requestSite: id < 469 ? "Sasti OB" : "Old workshop", category: "Vehicle",
    requestStatus: "Closed", requestStart: "2026-09-10 10:00:00", requestClosed: id === 474 ? "—" : "2026-09-10T05:30:00Z"}));
  const props = {rows, regions: REGION_DATA, rowsAreScoped: true, requestRecords: true, showBdClosingTime: true, title: "BD Out",
    Status: ({children}) => children, formatDate: formatDisplayDateTime, ActionsTable: ({children}) => React.createElement("table", null, children)};
  const render = () => {cursor = 0; return Component(props);};
  const verify = (tree, count, label) => {
    const table = descendants(tree, (node) => node.type === props.ActionsTable)[0];
    assert.equal(descendants(table, (node) => node.type === "tr").length - 1, count);
    assert.ok(table.props.exportTitle.endsWith(label));
    assert.equal(table.props.printTitle, table.props.exportTitle);
    const columns = dateColumnsFirst(tableModel(table.props.children).columns);
    assert.deepEqual(columns.slice(0, 4).map(column => column.label), ["Status", "Started", "ETC", "BD closing time"]);
    const dataRows = descendants(descendants(table, node => node.type === "tbody"), node => node.type === "tr");
    const exported = tableExportModel(dataRows, columns, columns.map(column => column.key));
    assert.equal(exported.rows.length, count);
    const closing = exported.columns.find(column => column.label === "BD closing time");
    assert.equal(closing.value(exported.rows[0]), "10-09-26 11:00:00 AM");
    if (label !== "WCL") assert.equal(closing.value(exported.rows.at(-1)), "Not recorded");
    // Render the real children as well, including all FilterTabRow controls.
    const html = renderToStaticMarkup(tree);
    assert.ok(!html.includes(`${count} of ${count} records`));
    assert.equal(table.props.toolbarPortal, true);
    assert.equal(descendants(tree, node => node.props.className === "dashboard-record-toolbar").length, 1);
    assert.equal((html.match(/<b>JOB-/g) || []).length, count);
  };
  let tree = render(); verify(tree, 475, "All regions");
  descendants(tree, (node) => node.props.role === "tab" && node.props.id === "test-records-WCL")[0].props.onClick();
  tree = render(); verify(tree, 469, "WCL");
  descendants(tree, (node) => node.props.role === "tab" && node.props.id === "test-records-unmapped")[0].props.onClick();
  tree = render(); verify(tree, 6, "Other / unassigned");
  descendants(tree, (node) => node.props.className === "dashboard-record-reset")[0].props.onClick();
  tree = render(); verify(tree, 475, "All regions");
  // Date filtering happens before the region/site counts and before Print/Export receive rows.
  rows[0].requestStart = "2026-09-09 23:59:59";
  rows[474].requestStart = "—";
  descendants(tree, (node) => node.type === props.ActionsTable)[0].props.recordDateFilter.onChange("__date_range__:2026-09-10|2026-09-10");
  tree = render();
  let datedTable = descendants(tree, (node) => node.type === props.ActionsTable)[0];
  assert.equal(descendants(datedTable, node => node.type === "tr").length - 1, 473);
  assert.doesNotMatch(renderToStaticMarkup(tree), /473 of 473 records/);
  datedTable.props.recordDateFilter.onChange("__date_range__:2026-09-12|2026-09-12");
  tree = render();
  assert.doesNotMatch(renderToStaticMarkup(tree), /0 of 0 records/);
  descendants(tree, (node) => node.type === props.ActionsTable)[0].props.recordDateFilter.onChange("");
  tree = render(); verify(tree, 475, "All regions");
  props.showBdClosingTime = false;
  assert.doesNotMatch(renderToStaticMarkup(render()), /<th>BD closing time<\/th>/);
});
import {matchesSmartSearch} from '../smart-search.mjs';
