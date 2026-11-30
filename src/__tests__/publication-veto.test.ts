import {it,expect,vi} from 'vitest';
import {app} from '../app.js';
import {AdapterRegistry} from '../adapter-registry.js';
const mission={operationId:'veto-fixture',title:'Book',objective:'Preview',requiredCapabilities:['social.publish'],authorizedResources:['social.publish'],authorizationPolicy:{externalAction:'requires-human-approval' as const},context:{id:'author-books',metadata:{socialPublication:{dryRun:false}}}};
it('HTTP boundary honors owner policy before selecting an adapter or any external resource',async()=>{
 const response=await app.request('/mission',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(mission)});
 const body=await response.json();expect(body.status).toBe('waiting-authorization');expect(body.output.reason).toBe('HUMAN_PUBLICATION_VETO');
});
it('the direct adapter boundary cannot bypass a veto with authorizedResources',async()=>{
 const registry=new AdapterRegistry();const adapter=registry.register({id:'books',name:'Books',capabilities:['social.publish'],executeUrl:'https://simulated.example/adapter'});
 const request=vi.fn<typeof fetch>(async()=>Response.json({status:'completed',output:{scheduled:false}}));
 const blocked=await registry.execute(adapter,mission,request);expect(blocked.status).toBe('waiting-authorization');expect(request).not.toHaveBeenCalled();
 await registry.execute(adapter,{...mission,context:{...mission.context,metadata:{socialPublication:{dryRun:true}}}},request);
 expect(request).toHaveBeenCalledOnce();expect(JSON.parse(String(request.mock.calls[0][1]?.body)).mission.authorizationPolicy.externalAction).toBe('requires-human-approval');
});
