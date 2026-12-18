import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ApiError, post } from "@/lib/api";

/** A change with its toast: the words on success, the backend's code in the reader's language on failure. */
export const useAction = () => {
  const { t } = useTranslation();
  const client = useQueryClient();
  return async <T,>(path: string, body: unknown, done: (result: T) => string) => {
    try {
      const result = await post<T>(path, body);
      toast.success(done(result));
      await client.invalidateQueries({ queryKey: ["panel"], predicate: (query) => query.queryKey[1] !== "me" });
      return result;
    } catch (error) {
      toast.error(error instanceof ApiError ? t(`apiErrors.${error.code}`, { defaultValue: error.message }) : t("errors.network"));
      return null;
    }
  };
};
