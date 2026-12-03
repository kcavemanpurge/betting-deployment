export interface AuthIdentityClaims {
  uid: string | undefined;
  email: string | undefined;
  emailVerified: boolean | undefined;
  signInProvider: string | undefined;
}

export function isSupportedVerifiedIdentity(claims: AuthIdentityClaims): boolean {
  return Boolean(
    claims.uid &&
    claims.email &&
    claims.emailVerified === true &&
    (claims.signInProvider === 'google.com' || claims.signInProvider === 'password')
  );
}
