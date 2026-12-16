// Runs before hydration so even the first router prefetch belongs to this
// view. All other tabs and the surrounding administrator keep their own fetch.
export const phoneBootstrap = `(function(){
  if(window===window.top)return;
  var id=new URL(location.href).searchParams.get('__phone');
  if(!id)return;
  Object.defineProperty(window,'__mbmPhone',{value:id});
  document.documentElement.dataset.mbmPhone='true';
  var send=window.fetch.bind(window);
  window.fetch=async function(input,options){
    var url=new URL(input instanceof Request?input.url:input,location.href);
    if(url.origin!==location.origin||url.pathname.indexOf('/_next/')===0)return send(input,options);
    var h=new Headers(options&&options.headers||(input instanceof Request?input.headers:undefined));
    h.set('x-moris-phone',id);
    var result=await send(input,Object.assign({},options,{headers:h,cache:'no-store'}));
    if((result.status===403||result.status===409)&&result.headers.get('x-phone-denied')){
      parent.postMessage({type:'mbm-phone-denied',viewId:id,status:result.status},location.origin);
    }
    return result;
  };
  ['pushState','replaceState'].forEach(function(op){
    var original=history[op].bind(history);
    history[op]=function(state,title,href){
      if(href!=null){
        var next=new URL(href,location.href);
        if(next.origin===location.origin){
          next.searchParams.set('__phone',id);
          href=next.href;
        }
      }
      return original(state,title,href);
    };
  });
  document.addEventListener('submit',function(event){
    if(event.target.hasAttribute('data-account-sign-out')){
      event.preventDefault();event.stopImmediatePropagation();
      parent.postMessage({type:'mbm-phone-close',viewId:id},location.origin);
    }
  },true);
  document.addEventListener('click',function(event){
    var link=event.target.closest&&event.target.closest('a[href]');
    if(!link)return;
    var url=new URL(link.href,location.href);
    if(url.origin!==location.origin||url.pathname.indexOf('/auth/')===0||link.target==='_top'){
      event.preventDefault();event.stopImmediatePropagation();return;
    }
    if(link.target==='_blank')link.target='_self';
  },true);
})();`
