import type {ExternalMissionRequest} from './adapter-registry.js';
/** An explicit owner veto takes precedence over resource authorization. */
export function publicationBlocked(mission: Pick<ExternalMissionRequest,'requiredCapabilities'|'context'|'authorizationPolicy'>): boolean {
  if (!mission.requiredCapabilities.includes('social.publish')) return false;
  const publication = mission.context.metadata?.socialPublication as Record<string, unknown> | undefined;
  return publication?.humanVeto === true || (publication?.approval as {status?: string} | undefined)?.status === 'rejected' ||
    ((mission.authorizationPolicy?.externalAction === 'requires-human-approval' || (publication?.authorizationPolicy as {externalAction?:string}|undefined)?.externalAction === 'requires-human-approval') && publication?.dryRun !== true);
}
