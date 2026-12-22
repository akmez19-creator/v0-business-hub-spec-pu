// $1 is the selected delivery. A gift may be attached to a paid add-on.
// Source links on exchanges and trade-ins point to other orders and must
// never cause those previous sales to move. UNION terminates cyclic links.
export const cmsFamily = `with recursive family(id) as (
      select id from public.deliveries where id=$1
      union
      select b.id from family f join public.deliveries a on a.id=f.id
      join public.deliveries b on b.parent_delivery_id=a.id or a.parent_delivery_id=b.id
        or (b.source_delivery_id=a.id and b.sales_type='free_item')
        or (a.source_delivery_id=b.id and a.sales_type='free_item')
    )`
