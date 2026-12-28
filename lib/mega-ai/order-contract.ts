export const signals = ['cancellation','quantity','extra','product','address','date','number','pack'] as const
export type Signal = typeof signals[number]
export type ScanMessage = {at:string,direction:'in'|'out',text:string}
export type ScanOrder = {
  id:string,code:string|null,day:string|null,createdAt:string,qty:number|null,label:string|null,product:string|null,
  confirmedAt:string|null,cancelledCall:boolean,issued:boolean,multi:boolean,link:'linked'|'unlinked'|'ambiguous',
  incomplete:boolean,messages:ScanMessage[],edits:{field:string,at:string}[]
}

export type OrderAlert = {
  id:string,code:string|null,day:string|null,issued:boolean,multi:boolean,confirmed:boolean,
  afterConfirmation:boolean,signals:Signal[],latest:string|null,link:ScanOrder['link'],incomplete:boolean
}
export type OrderReport = {
  at:string,open:number,confirmed:number,linked:number,unlinked:number,ambiguous:number,incomplete:number,
  flagged:number,afterConfirmation:number,issuedFlags:number,overflow:boolean,
  alerts:OrderAlert[]
}
