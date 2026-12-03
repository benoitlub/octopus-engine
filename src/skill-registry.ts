export interface Skill {
  id: string;
  version: string;
  description: string;
  capabilities: readonly string[];
  permissions: readonly string[];
  evidence: readonly string[];
  instructions: string;
}
export class SkillRegistry {
  private entries = new Map<string, Skill>();
  register(skill: Skill): void {
    if (!/^[a-z][a-z0-9-]*$/.test(skill.id) || !/^\d+\.\d+\.\d+$/.test(skill.version) || !skill.instructions.trim() || !skill.evidence.length || !skill.capabilities.length) throw new Error("Invalid skill manifest");
    const key = skill.id + "@" + skill.version;
    if (this.entries.has(key)) throw new Error("Skill version already registered");
    this.entries.set(key, structuredClone(skill));
  }
  resolve(id: string, version: string, capabilities: readonly string[], permissions: readonly string[]): Skill | undefined {
    const s = this.entries.get(id + "@" + version);
    if (!s || !s.capabilities.every(c => capabilities.includes(c)) || !s.permissions.every(p => permissions.includes(p))) return undefined;
    return structuredClone(s);
  }
  list(): Skill[] { return [...this.entries.values()].map(s => structuredClone(s)); }
}
export const garden = new SkillRegistry();
for (const skill of [
  {id:"marketing",description:"Plan a campaign",capabilities:["copy.generate"],permissions:[],evidence:["campaign brief","source references"],instructions:"Use verified product facts; draft only. Do not publish."},
  {id:"quantitative-research",description:"Evaluate hypotheses",capabilities:["research.analyze"],permissions:[],evidence:["chronological test","cost assumptions","risk report"],instructions:"Paper research only; reject missing evidence and lookahead."},
  {id:"video-production",description:"Produce a video plan",capabilities:["copy.generate"],permissions:[],evidence:["shot list","asset requirements"],instructions:"Prepare a storyboard and identify missing assets; never claim rendering without a file."},
  {id:"self-evaluation",description:"Learn from outcomes",capabilities:["research.analyze"],permissions:[],evidence:["observed outcome","failure reason","next test"],instructions:"Distinguish verified outcomes from claims; propose reversible changes."}
]) garden.register({...skill,version:"1.0.0"});
