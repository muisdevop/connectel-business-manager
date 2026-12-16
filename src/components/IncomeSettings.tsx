import { useState } from "react";
import { Settings2 } from "lucide-react";
import { toast } from "sonner";
import { api, messageFor } from "@/lib/api";
import { useAuth } from "@/auth/AuthContext";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EditableChipList } from "@/components/PortCustomizeDialog";

export function IncomeSettings() {
  const { refresh } = useAuth();
  const [open, setOpen] = useState(false);
  const [types, setTypes] = useState<string[]>([]);
  const [distributors, setDistributors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  async function show() {
    try {
      const meta = await api.meta();
      setTypes(meta.income_types);
      setDistributors(meta.distributors);
      setOpen(true);
    } catch (err) { toast.error(messageFor(err)); }
  }
  async function save() {
    setSaving(true);
    try {
      await api.updateCustomerOptions({ income_types: types, distributors });
      await refresh();
      setOpen(false);
      toast.success("Income options updated.");
    } catch (err) { toast.error(messageFor(err)); }
    finally { setSaving(false); }
  }
  return <>
    <Button variant="outline" onClick={() => void show()}><Settings2 />Income settings</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Income settings</DialogTitle>
          <DialogDescription>Manage receipt types and distributor names. Existing receipts keep their original labels.</DialogDescription>
        </DialogHeader>
        <EditableChipList label="Income types" hint="Used for manual ISP receipts. Ledger payments use the charge type."
          items={types} lockedItems={["Distributor"]} placeholder="e.g. Static IP rental" onChange={setTypes} />
        <EditableChipList label="Distributors" hint="Shared with customer profiles. Names assigned to customers remain available."
          items={distributors} placeholder="e.g. North Zone Fiber" onChange={setDistributors} />
        <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button disabled={saving} onClick={() => void save()}>Save income settings</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
