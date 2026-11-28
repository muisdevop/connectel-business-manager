import { Clock } from "lucide-react";
import { Link } from "@/lib/router";
import { useAuth } from "@/auth/AuthContext";
import { firstAccessibleRoute } from "@/lib/resources";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export function ComingSoon({ title, description }: { title: string; description: string }) {
  const { permissions } = useAuth();
  return (
    <Card className="mx-auto max-w-lg items-center gap-4 px-6 py-16 text-center shadow-xs">
      <div className="flex size-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
        <Clock className="size-7" />
      </div>
      <div className="space-y-1.5">
        <Badge variant="outline" className="mb-1 border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400">
          Coming Soon
        </Badge>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <p className="max-w-sm text-sm text-muted-foreground">{description}</p>
      </div>
      <Button asChild><Link to={firstAccessibleRoute(permissions)}>Back to home</Link></Button>
    </Card>
  );
}
