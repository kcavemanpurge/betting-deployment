export interface AuthIdentityClaims {
  uid: string | undefined;
  email: string | undefined;
  emailVerified: boolean | undefined;
  phoneNumber: string | undefined;
  signInProvider: string | undefined;
}

export function isSupportedVerifiedIdentity(claims: AuthIdentityClaims): boolean {
  return Boolean(
    claims.uid &&
    claims.email &&
    claims.emailVerified === true &&
    claims.phoneNumber?.trim() &&
    (claims.signInProvider === 'google.com' || claims.signInProvider === 'password')
  );
}
