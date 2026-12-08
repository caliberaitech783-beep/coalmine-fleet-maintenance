import {indiaDateTimeEpoch} from '../report-date-range.mjs';
import {repairTypeKey} from '../repair-classification.mjs';
import {requestStatusLabel} from './request-status.mjs';
import {requestsWithDoorNumbers} from '../equipment-door.mjs';

const text=value=>String(value||'').trim();
const service=row=>['wgm','scheduled'].includes(repairTypeKey(row.classification?.repairType||row.category));
const column=(key,label,value=row=>row[key])=>({key,label,value});
// Add-ons persist reciprocal links and start at the original closure timestamp.
// Ordinary concurrent linked breakdowns must not appear as closure follow-ups.
export function buildClosureFollowupReport(requests=[],equipmentRecords=[]) {
  const records=requestsWithDoorNumbers(requests,equipmentRecords);
  const byRef=new Map(records.map(row=>[row.ref,row]));
  const rows=[];
  for(const child of records){
    const started=indiaDateTimeEpoch(child.start);
    if(!Number.isFinite(started))continue;
    const parents=[...new Set(Array.isArray(child.linkedRequestReferences)?child.linkedRequestReferences:[])].map(ref=>byRef.get(ref)).filter(parent=>
      parent && parent.ref!==child.ref && service(parent) &&
      Array.isArray(parent.linkedRequestReferences) && parent.linkedRequestReferences.includes(child.ref) &&
      indiaDateTimeEpoch(parent.closedAt)===started && indiaDateTimeEpoch(parent.start)<started &&
      ((text(parent.chassis)&&text(parent.chassis).toLowerCase()===text(child.chassis).toLowerCase()) ||
       (text(parent.door)&&text(parent.door).toLowerCase()===text(child.door).toLowerCase())));
    if(parents.length!==1)continue;
    const parent=parents[0];
    rows.push({...child,originalRef:parent.ref,originalRepairType:parent.classification?.repairType||parent.category,
      originalClosedAt:parent.closedAt,originalClosedBy:parent.closedBy||'',
      followupRepairType:child.classification?.repairType||child.category,
      followupCategory:child.classification?.breakdownCategory||child.category,
      followupSubCategory:child.classification?.breakdownSubCategory||child.subCategory});
  }
  rows.sort((a,b)=>indiaDateTimeEpoch(b.start)-indiaDateTimeEpoch(a.start)||text(a.ref).localeCompare(text(b.ref)));
  return {category:'maintenance',title:'Add New Request Report',
    description:'Follow-up requests created when closing WGM or Scheduled Service. Includes saved reciprocal request links whose new start matches the original closure. Date filters use the follow-up start; ordinary concurrent linked requests are excluded.',
    emptyMessage:'No closure follow-up requests match the selected filters',rows,dateValue:row=>row.start,rowKey:row=>row.ref,
    columns:[column('site','Location'),column('door','Door no.'),column('chassis','Chassis No'),
      column('originalRef','Original request'),column('originalRepairType','Original repair type'),
      column('originalClosedAt','Original closed at'),column('originalClosedBy','Original closed by'),
      column('ref','New request'),column('followupRepairType','New repair type'),
      column('followupCategory','Breakdown category'),column('followupSubCategory','Breakdown sub-category'),
      column('complaint','New complaint'),column('start','New request start'),
      column('owner','Requested by',row=>row.owner||row.requesterLogin),column('status','New request status',requestStatusLabel),
      column('acceptedAt','Accepted at'),column('closedAt','New request closed at')]};
}
