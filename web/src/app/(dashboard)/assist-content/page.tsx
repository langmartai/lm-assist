'use client';

import { AssistContentPage } from '@/components/assist-content/AssistContentPage';

export default function AssistContentRoute() {
  return (
    <AssistContentPage
      apiBasePath="/assist-content"
      title="Claude Playbooks"
      subtitle="The Claude MCP bootstrap & guide playbooks — override any unit fleet-wide, live, no deploy."
    />
  );
}
