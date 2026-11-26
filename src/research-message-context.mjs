/** Add viewer-relative metadata from the platform's delivery record. */
export function collaborationMessageFor(role, message) {
  const direction = message.from === role ? 'outgoing' : message.to === role ? 'incoming' : undefined;
  return { ...message, source: 'agent', direction };
}

export function collaborationOwnerInputFor(role, { id, taskId, text, at }) {
  return { id, taskId, text, at, source: 'user', from: `owner:${role}`, to: role, direction: 'incoming' };
}
