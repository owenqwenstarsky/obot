package api

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/obot"
)

// installObotRouteGuard restricts the served routes in obot builds. It must run
// before any route is registered: gin only applies engine middleware to routes
// added after it. Routes outside obot.RouteAllowed answer 404, as if they were
// not mounted. Default builds install nothing.
func (s *Server) installObotRouteGuard() {
	if !obot.Restricted || s == nil || s.engine == nil {
		return
	}
	s.engine.Use(func(c *gin.Context) {
		if !obot.RouteAllowed(c.FullPath()) {
			c.AbortWithStatus(http.StatusNotFound)
			return
		}
		c.Next()
	})
}

// registerObotManagementRoutes adds the obot endpoints to the v8 management
// group. They are registered in every build.
func (s *Server) registerObotManagementRoutes(v8 *gin.RouterGroup) {
	v8.GET("/obot/info", s.mgmt.GetObotInfo)
	v8.GET("/obot/accounts/:authIndex/quota", s.mgmt.GetObotAccountQuota)
	v8.POST("/obot/accounts/:authIndex/resets", s.mgmt.PostObotAccountReset)
}
