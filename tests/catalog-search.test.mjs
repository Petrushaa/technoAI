import {test} from "node:test";
import assert from "node:assert/strict";
import {findCatalogExample,matchesCatalogTerm} from "../web/app/catalog-search.mjs";

const parts=[{title:"Корпус 1",name:"Корпус 1.pdf",material:"ВЧ45 ГОСТ 7293-85"},
  {title:"Корпус 2",name:"Корпус 2 чертеж.pdf",material:"ВЧ45 ГОСТ 7293-85"},
  {title:"Вал 1",name:"Вал 1 чертеж.pdf",material:"Сталь 38Х2МЮА ГОСТ 4543-71",variant:"00"}];
test("Search by compound name/material and numeric token",()=>{
  assert.deepEqual(parts.filter(p=>matchesCatalogTerm(p,"Корпус 2 ВЧ45")).map(p=>p.title),["Корпус 2"]);
  assert.deepEqual(parts.filter(p=>matchesCatalogTerm(p,"ГОСТ 7293")).map(p=>p.title),["Корпус 1","Корпус 2"]);
  assert.deepEqual(parts.filter(p=>matchesCatalogTerm(p,"  ВАЛ   00  ")).map(p=>p.title),["Вал 1"]);
  assert.equal(matchesCatalogTerm(parts[1],"чертёж"),true);
  assert.equal(matchesCatalogTerm(parts[2],"Вал 2"),false);
  assert.equal(parts.every(p=>matchesCatalogTerm(p,"")),true);
});
test("example requires one exact catalog record for the requested drawing view", ()=>{
  const record={id:"target",title:"Вал 1",variant:"00",figure:"1",operations:1};
  const other=[{...record,title:"Вал 10"},{...record,title:"Вал 2"},
    {...record,figure:"2"},{...record,variant:"01"}];
  assert.equal(findCatalogExample([...other,record]),record);
  assert.equal(findCatalogExample(other),null);
  assert.equal(findCatalogExample([{...record,operations:0}]),null);
  assert.equal(findCatalogExample([record,{...record,id:"duplicate"}]),null);
});
