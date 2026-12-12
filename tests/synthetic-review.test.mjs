import assert from "node:assert/strict";
import {test} from "node:test";
import {EXAMPLE, importRemarks, issuePacket, turningInput} from "../web/app/synthetic-review.mjs";

const replyFor = ({operation, ...packet}) => ({
  ...packet, operation: operation.number,
  remarks: [
    {field:"actual_rpm",type:"missing",text:"Укажите обороты."},
    {field:"setup_min",type:"missing_source",text:"Требуется источник Тпз."},
  ],
});

test("valid remarks are repeatable and do not modify packet or inputs", async () => {
  const packet = await issuePacket(), before = JSON.stringify(packet);
  const reply = replyFor(packet);
  reply.remarks[0].text = "<b>Учебная заметка</b>";
  assert.deepEqual(importRemarks(JSON.stringify(reply),packet),reply.remarks);
  assert.deepEqual(importRemarks(JSON.stringify(reply),packet),reply.remarks);
  assert.equal(JSON.stringify(packet),before);
  assert.equal(packet.operation.inputs.actual_rpm,null);
  assert.equal(packet.operation.inputs.setup_min,null);
  assert.equal(packet.operation.gaps[1].proposed_min,12);
});

test("rejects foreign, superseded and malformed replies", async () => {
  const packet = await issuePacket(), other = await issuePacket();
  const reply = replyFor(packet), raw = JSON.stringify(reply);
  assert.notEqual(packet.package_id,other.package_id);
  assert.throws(()=>importRemarks(raw,other));
  assert.throws(()=>importRemarks(raw,null));
  const invalid = [
    {package_id:"foreign"}, {fingerprint:"changed"}, {operation:"020"}, {version:2}, {synthetic:false},
    {rpm:400}, {remarks:[{...reply.remarks[0],value:400}]}, {remarks:[{...reply.remarks[0],type:"missing_source"}]},
    {remarks:[reply.remarks[0],reply.remarks[0]]}, {remarks:[{...reply.remarks[0],text:"  "}]},
  ];
  for (const patch of invalid) assert.throws(()=>importRemarks(JSON.stringify({...reply,...patch}),packet));
  assert.throws(()=>importRemarks(raw.replace('"version":1','"version":2,"version":1'),packet),/Повторяющееся/);
  assert.throws(()=>importRemarks(raw+" ".repeat(8192),packet),/8 КиБ/);
});

test("only explicit human inputs form the demo calculation request", () => {
  for (const value of ["","0","-4","Infinity","900"]) assert.throws(()=>turningInput(value,"Учебный источник"));
  assert.throws(()=>turningInput("400","  "));
  assert.deepEqual(turningInput("400"," Учебный замер "),{
    ...EXAMPLE,actual_rpm:400,input_source:"Учебный замер",setup_min:null,demo:true,
  });
});
