import { Link, useParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { api } from "./api";
import { Dots } from "./Dots";
import { RatingCard, type Rating } from "./ProfileRating";
import "./profile.css";

type Member = {
  id: string;
  username: string;
  full_name: string | null;
  bio: string | null;
  status: string | null;
  sharing: boolean;
  avatar_url: string | null;
  rating: Rating;
  mine: boolean;
};

/** Another member's profile: who they are and whether to ask them for a resource. */
export default function PublicProfile() {
  const { username = "" } = useParams();
  const [member, setMember] = useState<Member | null>(null);
  const [error, setError] = useState("");
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    let active = true;
    setMember(null); setError(""); setBroken(false);
    api(`/users/${encodeURIComponent(username)}/profile`)
      .then((found: Member) => active && setMember(found))
      .catch((e: any) => active && setError(e.message));
    return () => { active = false; };
  }, [username]);

  if (error) return <div className="card" role="alert"><p>{error}</p></div>;
  if (!member) return <p role="status">Loading<Dots /></p>;
  const name = member.full_name || member.username;

  return (
    <div className="profile-top">
      <div className="card profile-hero">
        <div className="profile-avatar">
          <div className="avbig">
            {member.avatar_url && !broken
              ? <img src={member.avatar_url} alt="" onError={() => setBroken(true)} />
              : <span>{name.slice(0, 1).toUpperCase()}</span>}
          </div>
        </div>
        <div className="profile-hero-info">
          <h1>{name}</h1>
          <p className="profile-username">@{member.username}</p>
          <p className="profile-bio">{member.bio || "No bio added yet."}</p>
          <div className="profile-actions-row">
            {member.status && <span className="profile-chip">{member.status}</span>}
            {member.mine
              ? <Link className="pill sm" to="/profile">Go to my profile</Link>
              : <Link className="pill sm" to={`/messages/${member.id}`} state={{ name: member.username }}>Message</Link>}
          </div>
        </div>
      </div>
      <RatingCard rating={member.rating} sharing={member.sharing} />
    </div>
  );
}
