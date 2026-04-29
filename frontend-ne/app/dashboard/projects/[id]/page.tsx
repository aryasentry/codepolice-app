"use client";
import { useParams, useRouter } from "next/navigation";
import { useEffect } from "react";

export default function ProjectRoot() {
  const params = useParams();
  const router = useRouter();
  useEffect(() => {
    router.replace(`/dashboard/projects/${params.id}/issues`);
  }, [params.id, router]);
  return null;
}