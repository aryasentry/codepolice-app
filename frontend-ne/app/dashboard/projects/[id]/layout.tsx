"use client";

import ProjectSidebar, { ProjectTopBar } from "@/components/ProjectSidebar";
import AiPanel from "@/components/AiPanel";
import { AiPanelProvider, useAiPanel } from "@/lib/ai-panel-context";
import { useProjects } from "@/lib/project-context";
import { useParams } from "next/navigation";
import { Sparkles } from "lucide-react";

// Inner layout — needs access to AiPanelContext
function ProjectLayoutInner({ children }: { children: React.ReactNode }) {
  const params = useParams();
  const projectId = params.id as string;
  const { getProject } = useProjects();
  const project = getProject(projectId);
  const { isOpen, toggle } = useAiPanel();

  return (
    <div className="min-h-screen bg-background">
      <ProjectSidebar collapsed={isOpen} />
      {/* Shift main content right based on sidebar width */}
      <div
        className={`min-h-screen transition-all duration-200 ${
          isOpen ? "ml-[64px] pr-[400px]" : "ml-[260px]"
        }`}
      >
        <ProjectTopBar
          projectName={project?.name || "Project"}
          aiButton={
            <button
              onClick={toggle}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                isOpen
                  ? "bg-primary text-white"
                  : "bg-primary/10 text-primary hover:bg-primary/20"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              AI
            </button>
          }
        />
        <main className="p-6">{children}</main>
      </div>
      <AiPanel />
    </div>
  );
}

export default function ProjectLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AiPanelProvider>
      <ProjectLayoutInner>{children}</ProjectLayoutInner>
    </AiPanelProvider>
  );
}
