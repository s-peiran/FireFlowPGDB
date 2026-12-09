import React from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import { LoginForm } from "../_components/forms/login-form";
import { appPath } from "@/lib/app-path";
import { isOidcConfigured, isOidcOnly } from "@/lib/oidc-config";

export const dynamic = "force-dynamic";

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const oidcEnabled = isOidcConfigured();
  const oidcOnly = isOidcOnly();

  return (
    <div
      className="min-h-screen bg-cover bg-center flex items-center justify-center"
      style={{ backgroundImage: `url('${appPath("/login-bg.jpg")}')` }}
    >
      <div className="w-full max-w-md rounded-2xl shadow-xl overflow-hidden bg-white/30 backdrop-blur-md border border-white/20">
        <div className="h-1 bg-orange-500 w-full" />
        <div className="px-8 py-10">
          <h1 className="text-3xl font-bold text-center text-orange-600 mb-6">
            Login
          </h1>
          <Image
            src={appPath("/Fireflow.svg")}
            alt="FireFlow Logo"
            width={96}
            height={96}
            className="object-contain mx-auto"
          />

          {error && (
            <div className="mt-4 rounded-lg border border-red-300 bg-red-50/90 px-4 py-3 text-sm text-red-700">
              {error === "db_unavailable"
                ? "Database connection failed during sign-in. Make sure PostgreSQL is running on port 5432 (e.g. docker compose up -d db) and try again."
                : error === "oidc_claims"
                  ? "SSO succeeded, but your identity token did not include a usable email address or subject claim."
                  : "We couldn't sign you in with SSO. Check your OIDC configuration, verify your email address, or try again."}
            </div>
          )}

          {oidcEnabled && (
            <div className="mt-6">
              <a
                href={appPath("/api/auth/login")}
                className="flex w-full items-center justify-center gap-2 rounded-md bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-orange-700"
              >
                <span>Continue with SSO</span>
                <ArrowUpRight className="h-4 w-4" />
              </a>
            </div>
          )}

          {oidcEnabled && !oidcOnly && (
            <div className="relative my-6 flex items-center">
              <div className="flex-grow border-t border-gray-300/80" />
              <span className="mx-3 flex-shrink text-xs uppercase tracking-wider text-gray-600">
                or sign in with email
              </span>
              <div className="flex-grow border-t border-gray-300/80" />
            </div>
          )}

          {!oidcOnly && (
            <>
              <LoginForm />
              <div className="mt-6 text-center">
                <p className="text-sm text-gray-700">
                  Don&apos;t have an account?{" "}
                  <Link
                    href="/sign-up"
                    className="text-orange-500 hover:text-orange-600 font-medium transition-colors"
                  >
                    Sign up here
                  </Link>
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
