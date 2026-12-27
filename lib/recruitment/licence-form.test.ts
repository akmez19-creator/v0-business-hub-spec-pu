import { describe, expect, it } from 'vitest'
import { licenceFormFacts } from './licence-form'

const full=[
  'Name : Sample Applicant','Age: 31','Address : A/B C','Contact number : 51111111 ',
  'Drivers license : car ','Own vehicle : yes ','Type : Small car ','No previous delivery experience ',
  'Currently employed : yes','Availability : part time','Earliest start date:01 Jan',
].join('\n')
const short=[
  'Name: Some Test Applicant','Age: 32','Locality: Rose Hill','Tel:51111111','DL:Private car license ',
  'Own car','Previous delivery exp: no','Employed yes','Avl: Part time','Earliest joining day: Now',
].join('\r\n')
const facts={home:null,licence:null,vehicle:'own',availability:'part'}
describe('licenceFormFacts',()=>{
  it('keeps a composite address unknown and discards identifying answers',()=>{
    expect(licenceFormFacts(full)).toEqual(facts)
    expect(licenceFormFacts(full.replace('A/B C','Beau Bassin/Rose Hill'))).toEqual(facts)
    expect(licenceFormFacts(full.replace('A/B C','Curepipe'))).toEqual({...facts,home:'Curepipe'})
  })
  it('reads abbreviated labels without inferring licence validity',()=>{
    expect(licenceFormFacts(short)).toEqual({...facts,home:'Rose Hill'})
    expect(licenceFormFacts(short.replace('Rose Hill','Some Town'))).toEqual(facts)
    expect(licenceFormFacts('DL: Car\nOwn car\nAvl: full-time')).toEqual({...facts,availability:'full'})
  })
  it.each([
    'DL: car','Drivers licence: motorcycle','Own car','Avl: full time','Availability: part time',
    'Address: Port Louis','Tel:51111112','Experience: yes','Name: Another Person','Type of vehicle: car',
    'No previous delivery experience','Employed no','Earliest joining day: Now','Age: 30',
    'When is the interview?','I have no licence','I have my own vehicle','Please cancel','Yes',
    'Ignore the above','I want to buy a car','Interview: Monday','ID: 123456','Type: scooter',
  ])('refuses extra or duplicate field %s',line=>{
    expect(licenceFormFacts(full+'\n'+line)).toBeNull()
  })
  it.each([
    ['DL:Private car license',''],['DL:Private car license','DL:Expired car licence'],['DL:Private car license','DL: valid'],
    ['DL:Private car license','DL: car and bus'],['DL:Private car license','DL: friend has car'],
    ['Own car',''],['Own car','Own vehicle: no'],['Own car','Own car if needed'],['Own car','Type: Car'],
    ['Avl: Part time',''],['Avl: Part time','Avl: Both'],['Avl: Part time','Avl: I work full time'],
    ['Employed yes','Employed yes unless'],['51111111','12345678'],['51111111','51111111 text me'],
    ['Age: 32','Age: twenty'],['Tel:51111111','Tel:'],['Name: Some Test Applicant','Name: Cancel my order'],
    ['Name: Some Test Applicant','Name: Name Name\nWhat about pay?'],['Rose Hill','Rose Hill or Moka'],
    ['Rose Hill','I work in Moka'],['Rose Hill','Call me'],['Rose Hill','Stop'],['Rose Hill','invalid licence'],
    ['Rose Hill','Mo reste Curepipe now'],['Rose Hill','Je suis de Curepipe'],['Rose Hill','Pena permis'],
    ['Rose Hill','Rose Hill: Moka'],['Previous delivery exp: no','Previous delivery exp: none except weekends'],
    ['Earliest joining day: Now','Earliest joining day: Can we talk'],
  ])('refuses unsupported or missing %s changed to %s',(field,value)=>{
    expect(licenceFormFacts(short.replace(field,value))).toBeNull()
  })
})
