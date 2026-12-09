/**
 * Google and Apple sign-in went through the retired provider.
 * Email and password, including password reset, remain.
 */
export function SocialAuthButtons(_props: { surface: "auth" | "modal" | "plaque"; disabled?: boolean }) {
  return (
    <p className="text-center text-sm text-muted-foreground">
      Use email and password. If you signed in with Google or Apple, reset your password with the same email.
    </p>
  );
}
