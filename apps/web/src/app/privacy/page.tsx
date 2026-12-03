export default function PrivacyPage() {
  return (
    <main className="prose mx-auto max-w-3xl p-8">
      <h1>Privacy policy</h1>
      <p>
        <strong>
          Template — operator contact, jurisdiction and effective date need legal review before
          launch.
        </strong>
      </p>
      <p>
        Meeting Hub stores account details, workspace membership, invitations, meeting metadata,
        participant names and decision PDFs. Recording requires participant acknowledgement.
        Workspace owners control external AI processing and content retention.
      </p>
      <p>
        When enabled, Groq receives participant audio for transcription and Google Gemini or Groq
        receives transcript text for analysis. Their own retention and processing terms apply.
        Gemini free-tier inputs and outputs may be used to improve Google products.
      </p>
      <p>
        Audio is temporary. It is removed after successful transcription or permanent failure, and
        expires within 48 hours even when processing is deferred. Meeting Hub cannot control
        third-party AI retention. The default PDF-only policy removes transcript content after a
        verified PDF is saved. Owners may choose to retain transcripts.
      </p>
      <p>
        Workspace owners can export JSON with authenticated PDF links and delete the workspace,
        including its PDFs. You can delete your account at <a href="/account">Account</a> after
        transferring ownership or deleting owned workspaces. Shared workspace contributions remain
        until the workspace owner deletes them.
      </p>
      <p>
        Encrypted backups rotate after the configured retention period (default seven nightly
        snapshots). Deletions must be replayed after a restore before reopening service. Contact the
        deployment operator for access, correction or deletion requests.
      </p>
      <a href="/terms">Terms</a>
    </main>
  );
}
