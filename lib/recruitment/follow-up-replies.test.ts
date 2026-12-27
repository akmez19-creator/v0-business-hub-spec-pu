import {expect,it} from 'vitest'
import {reviewAfterReply,routineReply} from './follow-up-replies'
import {intakeFacts} from './intake'
import type {Settings} from './contract'

const settings:Settings={intake:'open',mode:'automatic',rate:75,collect:true,faq:true,invite:false,adIds:[],location:''}
const previous='Do you have your own vehicle? Which town or village do you live in?'
const sample={previous,settings,staffForm:false,facts:intakeFacts([]),acknowledged:false,hasNotes:false}

it('asks for clarification when two places follow a vehicle and never guesses which one',()=>{
  const bodies=['Yes own car\nBel Air R.S \nPont Lardier']
  expect(routineReply({...sample,bodies})).toContain('which town or village')
  expect(routineReply({...sample,bodies,hasNotes:true})).toBeNull()
  expect(routineReply({...sample,bodies,acknowledged:true})).toBeNull()
})
it('understands an explicit vehicle and exact home answer in context',()=>{
  const answer={role:'applicant' as const,text:'Yes a van .am from rose hill'}
  expect(intakeFacts([{role:'team',text:previous},answer])).toMatchObject({vehicle:'own',home:'Rose Hill'})
  expect(intakeFacts([answer]).vehicle).toBeNull()
})
it.each(['Yes car who pays for fuel?', 'Yes car please call me', 'Yes car licence expired', 'Yes car\nPlease call me\nPort Louis',
  'Hi. I want to apply and cancel my order', 'Part time\nCar\nName\nTown\n50000000\nFull time',
  'Availability (Full-time / Part-time):\nCar\nName\nTown\n50000000',
  'Contact number: 50000000\nOwn vehicle: Car\nOwn vehicle: No\nAvailability: Part time\nTown',
  'Car\nName\nTown\n50000000\nPlease withdraw\nPart time',
])('never turns uncertain details into an automatic form receipt or a home question · %s',text=>{
  expect(routineReply({...sample,bodies:[text]})).toBeNull()
})
it('states what is unknown and continues intake and respects the FAQ and pause settings',()=>{
  const bodies=['Who pays for fuel?']
  expect(reviewAfterReply(routineReply({...sample,bodies})!)).toBeNull()
  expect(routineReply({...sample,bodies})).toMatch(/confirmed details about fuel.*\s+Do you have your own vehicle/)
  expect(routineReply({...sample,bodies,settings:{...settings,faq:false}})).toBeNull()
  expect(routineReply({...sample,bodies,settings:{...settings,mode:'paused'}})).toBeNull()
  expect(routineReply({...sample,bodies:[...bodies,'Change my delivery']})).toBeNull()
})
