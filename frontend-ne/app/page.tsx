"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { Shield, Github } from "lucide-react";

export default function LoginPage() {
  const { isAuthenticated, isLoading, login } = useAuth();
  const router = useRouter();

  // If already authenticated (e.g. token in URL or localStorage), send to dashboard
  useEffect(() => {
    if (!isLoading && isAuthenticated) {
      router.replace("/dashboard");
    }
  }, [isLoading, isAuthenticated, router]);

  if (isLoading) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-50">
        <div className="w-6 h-6 border-2 border-gray-300 border-t-black rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="h-screen flex items-center justify-center bg-gray-50">
      <div className="p-10 bg-white shadow-xl rounded-2xl text-center max-w-sm w-full">
        {/* Logo */}
        <div className="flex justify-center mb-6">
          <div className="w-14 h-14 bg-black rounded-xl flex items-center justify-center">
            <Shield className="w-8 h-8 text-white" />
          </div>
        </div>

        <h1 className="text-2xl font-bold text-gray-900 mb-2">CodePolice</h1>
        <p className="text-sm text-gray-500 mb-8">
          AI-powered code review &amp; team collaboration
        </p>

        <button
          onClick={login}
          className="w-full flex items-center justify-center gap-3 px-6 py-3 bg-gray-900 text-white rounded-xl hover:bg-black transition-colors font-medium"
        >
          <Github className="w-5 h-5" />
          Continue with GitHub
        </button>

        <p className="mt-6 text-xs text-gray-400">
          By continuing you agree to our Terms of Service.
        </p>
      </div>
    </div>
  );
}