import { Navigate, Outlet, useLocation } from "react-router-dom";
import useRefreshToken from "../hooks/useRefreshToken";

import React, { useContext, useEffect, useState } from "react";
import { authContext } from "../context/AuthContext";

const PersistLogin = () => {
  const [isLoading, setLoading] = useState(true);
  const refresh = useRefreshToken();
  const { auth } = useContext(authContext);
  const location = useLocation();

  useEffect(() => {
    let isMounted = true;

    const refreshToken = async () => {
      try {
        await refresh();
      } catch (err) {
        console.error(err);
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    !auth?.accessToken ? refreshToken() : setLoading(false);

    return () => {
      isMounted = false;
    };
  }, []);

  if (isLoading) {
    return <p>Loading</p>;
  }

  // [WHY]: Rendering <Outlet /> after a failed refresh exposes protected views and triggers
  //        unauthenticated API errors. Redirecting when accessToken is absent enforces route auth.
  // [HOW]: Check auth?.accessToken once loading finishes; redirect to /login with `replace` and
  //        preserve the attempted location in router state.
  // [INVARIANTS/WHEN]: Child routes under PersistLogin only mount when a non-empty accessToken exists.
  if (!auth?.accessToken) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <Outlet />;
};

export default PersistLogin;
