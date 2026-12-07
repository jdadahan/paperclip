import { afterEach, expect, it, vi } from "vitest";
import { authApi } from "./auth";

afterEach(() => vi.unstubAllGlobals());

it("changes only the authenticated user's password and always revokes other sessions", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ token: "synthetic-session-token" }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await authApi.changePassword({ currentPassword: "synthetic-old", newPassword: "synthetic-new" })).toBeUndefined();
  expect(fetchMock).toHaveBeenCalledWith("/api/auth/change-password", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ currentPassword: "synthetic-old", newPassword: "synthetic-new", revokeOtherSessions: true }),
  });
});
