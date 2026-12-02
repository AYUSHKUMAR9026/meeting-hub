import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { AuthShell } from '@/components/auth/auth-shell';
import { getMyWorkspaces, requireUser } from '@/lib/api/server';

import { CreateWorkspaceForm } from './create-workspace-form';

export const metadata: Metadata = { title: 'Create a workspace · Meeting Hub' };

export default async function OnboardingPage() {
  const user = await requireUser('/onboarding');
  const workspaces = await getMyWorkspaces();
  if (workspaces[0]) redirect(`/w/${workspaces[0].slug}`);
  return (
    <AuthShell
      title={workspaces.length ? 'Create another workspace' : `Welcome, ${user.name}`}
      description="A workspace holds your team's meetings, decisions and action items."
    >
      <CreateWorkspaceForm />
      <p className="mt-4 text-sm text-muted-foreground">
        Were you invited to a workspace? Open the link in your invitation email instead.
      </p>
    </AuthShell>
  );
}
