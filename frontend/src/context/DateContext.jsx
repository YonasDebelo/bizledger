import { createContext, useContext, useState } from "react";
import { getLocalIsoDate } from "../utils/formatters";

const DateContext = createContext(null);

export function DateProvider({ children }) {
  const [businessDate, setBusinessDate] = useState(() => getLocalIsoDate());

  return (
    <DateContext.Provider value={{ businessDate, setBusinessDate }}>
      {children}
    </DateContext.Provider>
  );
}

export function useBusinessDate() {
  const ctx = useContext(DateContext);
  if (!ctx) {
    throw new Error("useBusinessDate must be used inside a DateProvider");
  }
  return ctx;
}
