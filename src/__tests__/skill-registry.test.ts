import {describe,it,expect} from "vitest";
import {SkillRegistry,garden} from "../skill-registry.js";
describe("garden",()=>{
 it("requires capabilities",()=>expect(garden.resolve("marketing","1.0.0",[],[])).toBeUndefined());
 it("resolves exact version",()=>expect(garden.resolve("marketing","1.0.0",["copy.generate"],[])?.id).toBe("marketing"));
 it("does not grant permissions",()=>{
 const r=new SkillRegistry();r.register({id:"test",version:"1.0.0",description:"test",capabilities:["x"],permissions:["publish"],evidence:["receipt"],instructions:"test"});
 expect(r.resolve("test","1.0.0",["x"],[])).toBeUndefined();
 expect(r.resolve("test","1.0.0",["x"],["publish"])).toBeDefined();
 });
});
