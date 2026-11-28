import { Clock } from "lucide-react";
import { Link } from "@/lib/router";
import { useAuth } from "@/auth/AuthContext";
import { firstAccessibleRoute } from "@/lib/resources";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export function ComingSoon({ title, description }: { title: string; description: string }) {
  const { permissions } = useAuth();
  return (
    <div className="flex flex-col items-center justify-center gap-4 px-6 py-24 text-center">
      <div className="flex size-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Clock className="size-7" />
      </div>
      <div className="space-y-1.5">
        <Badge variant="outline" className="mb-1">Coming Soon</Badge>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <p className="max-w-sm text-sm text-muted-foreground">{description}</p>
      </div>
      <Button asChild><Link to={firstAccessibleRoute(permissions)}>Back to home</Link></Button>
    </div>
  );
}
