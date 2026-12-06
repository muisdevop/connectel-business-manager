import { useEffect, useState, type FormEvent } from "react";
import { Loader2, Plus, Settings2, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/auth/AuthContext";
import { api, messageFor } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function EditableChipList({
  label,
  hint,
  items,
  lockedItems = [],
  placeholder,
  onChange,
}: {
  label: string;
  hint: string;
  items: string[];
  lockedItems?: string[];
  placeholder: string;
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState("");

  function addItem() {
    const val = draft.trim();
    if (!val) return;
    if (items.some((i) => i.toLowerCase() === val.toLowerCase())) {
      setDraft("");
      return;
    }
    onChange([...items, val]);
    setDraft("");
  }

  return (
    <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
      <div>
        <Label className="text-sm font-semibold">{label}</Label>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => {
          const locked = lockedItems.includes(item);
          return (
            <Badge key={item} variant="secondary" className="gap-1 pr-1.5 font-normal">
              <span>{item}</span>
              {!locked ? (
                <button
                  type="button"
                  aria-label={`Remove ${item}`}
                  className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={() => onChange(items.filter((x) => x !== item))}
                >
                  <X className="size-3" />
                </button>
              ) : null}
            </Badge>
          );
        })}
      </div>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addItem();
            }
          }}
          placeholder={placeholder}
          className="h-8 text-sm"
        />
        <Button type="button" variant="outline" size="sm" className="h-8" onClick={addItem}>
          <Plus /> Add
        </Button>
      </div>
    </div>
  );
}

export function CustomizeCustomerOptionsDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const { meta, refresh } = useAuth();
  const [servicePorts, setServicePorts] = useState<string[]>([]);
  const [oltTypes, setOltTypes] = useState<string[]>([]);
  const [oltPorts, setOltPorts] = useState<string[]>([]);
  const [distributors, setDistributors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setServicePorts(meta?.service_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3", "Port 4"]);
    setOltTypes(meta?.olt_types ?? ["Unassigned", "GPON", "EPON"]);
    setOltPorts(meta?.olt_ports ?? ["Unassigned", "Port 1", "Port 2", "Port 3"]);
    setDistributors(meta?.distributors ?? ["Direct ConnecTEL"]);
    setError(null);
  }, [open, meta]);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.updateCustomerOptions({
        service_ports: servicePorts,
        olt_types: oltTypes,
        olt_ports: oltPorts,
        distributors,
      });
      await refresh();
      toast.success("Customer ports & distributor options updated.");
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) onOpenChange(next); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Settings2 className="size-4 text-primary" />
            Customize Service Ports, OLT Ports &amp; Distributors
          </DialogTitle>
          <DialogDescription>
            Add custom Service Ports, OLT Types / Ports, and saved Distributor labels across all Customer forms and filters.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <Alert variant="destructive"><TriangleAlert /><AlertDescription>{error}</AlertDescription></Alert>
        ) : null}

        <form className="space-y-3.5" onSubmit={(e) => void handleSave(e)}>
          <EditableChipList
            label="Service Ports"
            hint="Ports assigned to clients (e.g. Port 1–8, Switch B-P2, VLAN 104)."
            items={servicePorts}
            lockedItems={["Unassigned"]}
            placeholder="e.g. Port 5 or Switch-2 P1"
            onChange={setServicePorts}
          />
          <EditableChipList
            label="Service On (OLT Types)"
            hint="Access technology (e.g. GPON, EPON, XGPON, Fiber Direct)."
            items={oltTypes}
            lockedItems={["Unassigned"]}
            placeholder="e.g. XGPON"
            onChange={setOltTypes}
          />
          <EditableChipList
            label="OLT Ports"
            hint="OLT uplink / PON ports (e.g. Port 1–8, GPON-0/1, OLT2-P3)."
            items={oltPorts}
            lockedItems={["Unassigned"]}
            placeholder="e.g. Port 4 or OLT2-P1"
            onChange={setOltPorts}
          />
          <EditableChipList
            label="Custom Distributor Tags / Labels"
            hint="Saved reseller, dealer, or area distributor tags."
            items={distributors}
            placeholder="e.g. Shahbaz Fiber Zone"
            onChange={setDistributors}
          />

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              Save Customization
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
