import { Button } from "@/components/ui/button";
import { startWorkosAuth } from "@/lib/attribution";
import { trackSignupStarted } from "@/lib/signupFunnel";

type Surface = "auth" | "modal" | "plaque";

/**
 * Google and Apple start on the direct routes. Those routes send the browser
 * to WorkOS until AUTH_DIRECT_GOOGLE_ENABLED or AUTH_DIRECT_APPLE_ENABLED is
 * exactly "true" and the provider credentials are set. The word WorkOS is
 * not shown to users.
 */
export function SocialAuthButtons({ surface, disabled }: { surface: Surface; disabled?: boolean }) {
  const start = (method: "google" | "apple") => {
    trackSignupStarted(method, surface);
    void startWorkosAuth(`/api/auth/${method}/start?signupSurface=${surface}`);
  };

  return (
    <div className="space-y-2">
      <Button
        type="button"
        className="w-full min-h-11"
        disabled={disabled}
        onClick={() => start("google")}
        data-testid={`button-${surface}-google`}
      >
        Continue with Google
      </Button>
      <Button
        type="button"
        className="w-full min-h-11"
        disabled={disabled}
        onClick={() => start("apple")}
        data-testid={`button-${surface}-apple`}
      >
        Continue with Apple
      </Button>
      <p className="text-center text-xs text-muted-foreground">or use email</p>
    </div>
  );
}
