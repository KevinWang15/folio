import type { DocumentInvitation, PendingInvitation } from '#shared/documents.ts'
import type { Client } from '../db.ts'
import { hashToken } from '../tokens/secret.ts'

const columns = `i.id, i.email, i.role, i.document_reach AS reach, i.excluded_ids AS "excludedIds",
                 i.expires_at AS "expiresAt", i.document_id AS "documentId", i.invited_by AS "invitedBy"`

/** A document's open invitations, for the people who manage its access. */
export async function documentInvitations(client: Client, documentId: string) {
  const { rows } = await client.query<DocumentInvitation & { documentId: string; invitedBy: string }>(
    `SELECT ${columns} FROM document_invitations i WHERE document_id = $1 AND closed_at IS NULL AND expires_at > now()`,
    [documentId],
  )
  return rows
}

// The verified account can find its invitations after signup on another device.
// For a pre-provisioned account, require the emailed proof AND a matching address.
export async function pendingInvitations(client: Client, userId: string, proof?: string, id?: string) {
  const { rows } = await client.query<PendingInvitation & { invitedBy: string }>(
    `SELECT ${columns}, inviter.name AS inviter, d.title
       FROM document_invitations i JOIN documents d ON d.id = i.document_id
       JOIN users inviter ON inviter.id = i.invited_by JOIN users recipient ON recipient.id = $1
      WHERE i.email = lower(recipient.email) AND i.closed_at IS NULL AND i.expires_at > now()
        AND i.sent_at IS NOT NULL AND d.trashed_at IS NULL AND inviter.disabled_at IS NULL
        AND (recipient.email_verified_at IS NOT NULL OR i.token_hash = $2)
        AND ($3::uuid IS NULL OR i.id = $3) ORDER BY i.created_at DESC`,
    [userId, proof ? hashToken(proof) : null, id ?? null],
  )
  return rows
}
