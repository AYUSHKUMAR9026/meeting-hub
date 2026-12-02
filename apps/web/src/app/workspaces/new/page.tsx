import { AuthShell } from '@/components/auth/auth-shell';
import { requireUser } from '@/lib/api/server';
import { CreateWorkspaceForm } from '@/app/onboarding/create-workspace-form';

export default async function NewWorkspacePage() {
  await requireUser('/workspaces/new');
  return (
    <AuthShell title="Create a workspace" description="A space for your team's meetings.">
      <CreateWorkspaceForm onboarding={false} />
    </AuthShell>
  );
}
