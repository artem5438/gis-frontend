import { useState } from 'react'
import { Container, Nav, Navbar } from 'react-bootstrap'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { useNavGuard } from '../reports/navGuard'

export default function AppNavbar() {
  const navigate = useNavigate()
  const location = useLocation()
  const auth = useAuth()
  const guard = useNavGuard()
  const [expanded, setExpanded] = useState(false)

  const leave = () => {
    setExpanded(false)
    guard.ask(() => {
      void auth.logout().then(() => navigate('/'))
    })
  }

  const go = (path: string) => {
    setExpanded(false)
    guard.ask(() => navigate(path))
  }

  return (
    <Navbar
      expand="lg"
      sticky="top"
      expanded={expanded}
      onToggle={setExpanded}
      className="gis-navbar"
    >
      <Container fluid className="px-3 px-lg-4">
        <Navbar.Brand onClick={() => go('/')} style={{ cursor: 'pointer' }}>
          Норильск
        </Navbar.Brand>
        <Navbar.Toggle aria-controls="main-nav" aria-label="Открыть меню" />
        <Navbar.Collapse id="main-nav">
          <Nav className="ms-auto align-items-lg-center gis-navbar-links">
            <button
              type="button"
              className={`gis-nav-btn${location.pathname === '/' ? ' active' : ''}`}
              onClick={() => go('/')}
            >
              Главная
            </button>
            <button
              type="button"
              className={`gis-nav-btn${location.pathname === '/map' ? ' active' : ''}`}
              onClick={() => go('/map')}
            >
              Карта
            </button>
            {auth.account?.role ? (
              <button
                type="button"
                className={`gis-nav-btn${location.pathname === '/analytics' ? ' active' : ''}`}
                onClick={() => go('/analytics')}
              >
                Аналитика
              </button>
            ) : null}
            <button
              type="button"
              className={`gis-nav-btn${location.pathname === '/assistant' ? ' active' : ''}`}
              onClick={() => go('/assistant')}
            >
              Ассистент
            </button>
            {auth.account ? (
              <>
                {auth.account.role?.code === 'moderator' ? (
                  <button
                    type="button"
                    className={`gis-nav-btn${location.pathname === '/review' ? ' active' : ''}`}
                    onClick={() => go('/review')}
                  >
                    Заявки
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`gis-nav-btn${location.pathname === '/account' ? ' active' : ''}`}
                  onClick={() => go('/account')}
                >
                  {auth.account.full_name}
                </button>
                <button type="button" className="gis-nav-btn" onClick={leave}>
                  Выйти
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`gis-nav-btn${location.pathname === '/login' ? ' active' : ''}`}
                  onClick={() => go('/login')}
                >
                  Войти
                </button>
                <button
                  type="button"
                  className={`gis-nav-btn${location.pathname === '/register' ? ' active' : ''}`}
                  onClick={() => go('/register')}
                >
                  Регистрация
                </button>
              </>
            )}
          </Nav>
        </Navbar.Collapse>
      </Container>
    </Navbar>
  )
}
