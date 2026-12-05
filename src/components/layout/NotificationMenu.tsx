import type { IncomingInvitation } from "@/lib/types";
import type { SupplierAlert } from "@/hooks/useSupplierMonitoring";

export function NotificationMenu({
  invitations,
  supplierAlerts,
  onViewSupplierAlert,
  actionId,
  onRefresh,
  onRespond,
}: {
  invitations: IncomingInvitation[];
  supplierAlerts: SupplierAlert[];
  onViewSupplierAlert: (clientId: string) => void;
  actionId: string | null;
  onRefresh: () => void;
  onRespond: (invitation: IncomingInvitation, action: "accept" | "decline") => void;
}) {
  const count = invitations.length + supplierAlerts.length;
  return (
    <div className="notifications-menu">
      <div className="notifications-heading">
        <div>
          <b>Notifications</b>
          <small>
            {count ? `${count} pending ${count === 1 ? "notification" : "notifications"}` : "You're all caught up"}
          </small>
        </div>
        <button onClick={onRefresh} aria-label="Refresh workspace invitations">
          Refresh
        </button>
      </div>
      {supplierAlerts.map((alert) => (
        <article className="invitation-notification" key={alert.id}>
          <b>{alert.title}</b>
          <small>{alert.clientName}</small>
          {alert.messages.map((message) => <span key={message}>{message}</span>)}
          <div><button className="button secondary" onClick={() => onViewSupplierAlert(alert.clientId)}>View listings</button></div>
        </article>
      ))}
      {invitations.map((invitation) => (
          <article className="invitation-notification" key={invitation.id}>
            <b>{invitation.inviter_name} invited you</b>
            <span>
              {invitation.workspace_name} · {invitation.role}
            </span>
            <small>
              {invitation.client_ids.length
                ? `${invitation.client_ids.length} selected client${invitation.client_ids.length === 1 ? "" : "s"}`
                : "No selected clients"}
              {invitation.shared_table ? " · shared table" : ""}
            </small>
            <div>
              <button
                className="button secondary"
                disabled={actionId === invitation.id}
                onClick={() => onRespond(invitation, "decline")}
              >
                Decline
              </button>
              <button
                className="button primary"
                disabled={actionId === invitation.id}
                onClick={() => onRespond(invitation, "accept")}
              >
                {actionId === invitation.id ? "Working…" : "Accept"}
              </button>
            </div>
          </article>
      ))}
      {!count && <p className="notifications-empty">AliExpress alerts and workspace invitations will appear here.</p>}
    </div>
  );
}
