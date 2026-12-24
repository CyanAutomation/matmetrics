# MatPort one-account routing gate

The gate defaults to `off`. It uses a verified Better Auth subject and canonical
ID, one server-owned enrolled ID, and a signed read of the app mapping. The
mapping must have exactly one subject match, one canonical match, one exact
match and one `app_users` row. A missing or unavailable mapping denies the
request. Request parameters and email do not select the route.

In `pilot` mode, a verified MatPort session for the enrolled ID selects the
MatPort route. Other legacy sessions retain their existing application route.
An existing legacy session for the enrolled ID remains readable but cannot
write identity. The legacy auth Worker blocks new sessions and identity writes
for that ID, including old reset links. `rollback` returns the application
route to MatMetrics while preserving MatPort as identity writer. Do not switch
to `off` after migration: that would remove the legacy writer guard.

Both the application and legacy Auth Worker need the same mode and canonical
ID. The application also needs exact legacy and MatPort issuer values; the
MatPort exchange requires its own fixed Worker URL and host. The existing
verifier still trusts one configured issuer. No configuration in this change
enables a second issuer or changes Keiko's issuer. Before activation, review
how both old and new sessions can coexist, how a fresh sign-in reaches MatPort
without using an unverified email, and how the browser's auth routes enforce
the writer decision. The gate does not establish those trust and routing
contracts by itself. Keep production NO-GO until those decisions and the
isolated hosted rehearsal are approved and proven.
